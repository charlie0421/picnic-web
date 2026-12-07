'use client';

import { useEffect } from 'react';
import { useAuth } from '@/lib/supabase/auth-provider';
import {
  getConfirmedProfileUserId,
  watchProfileConfirmation,
} from '@/lib/supabase/auth-store-profile-confirmation';
import { useConfirmedProfileUserId } from '@/hooks/useConfirmedProfileUserId';
import { openMemberRequest } from '@/lib/supabase/member-request';

function runWhenIdle(callback: () => void) {
  if (typeof window === 'undefined') return;
  if ('requestIdleCallback' in window) {
    (window as any).requestIdleCallback(callback, { timeout: 5000 });
  } else {
    setTimeout(callback, 2000);
  }
}

export default function FirebaseMessagingInitializer() {
  const shouldInitializeMessaging =
    process.env.NODE_ENV === 'production' &&
    process.env.NEXT_PUBLIC_ENABLE_FIREBASE_MESSAGING !== 'false';

  // 필수 약관 동의 전에는 알림 권한을 묻지 않고 토큰도 등록하지 않는다(PICNIC-3353, D12).
  // 프로필은 /api/user/profile 이 200 일 때만 로드되고, 그 경로는 동의 전 회원에게 403 이다.
  // 개발 환경 가짜 프로필은 같은 id 라도 증거가 아니므로 확인 기록으로 판정한다.
  // 저장소는 프로필을 넣기 전에 기록하므로 프로필이 들어온 렌더에서 기록이 이미 있다.
  // 재로드 실패는 저장소 상태를 바꾸지 않고 기록만 지우므로 구독해서 다시 그린다(효과 정리가 cancelled 를 켠다).
  const { user, userProfile } = useAuth();
  const confirmedProfileUserId = useConfirmedProfileUserId();
  const memberId =
    user && userProfile && userProfile.id === user.id && confirmedProfileUserId === user.id
      ? user.id
      : null;

  useEffect(() => {
    if (!shouldInitializeMessaging || !memberId) {
      return;
    }

    if (typeof window === 'undefined') return;
    if (!('Notification' in window) || !('serviceWorker' in navigator)) return;

    // 회원이 바뀌거나 로그아웃하면 진행 중인 이전 회원의 등록을 멈춘다.
    let cancelled = false;
    let unsubscribeMessage: (() => void) | null = null;
    // 다시 그리기는 기록이 지워진 뒤에 온다. 권한 요청·등록 직전에 기록을 직접 다시 본다.
    const stillConfirmed = () => getConfirmedProfileUserId() === memberId;
    // SDK 는 실제 전송 전에 세션을 await 한다. 그 틈에 기록이 지워지거나 정리되면 신호로 전송을 막는다.
    const controller = new AbortController();
    const stopWatch = watchProfileConfirmation(memberId, () => controller.abort());

    const start = async () => {
      try {
        if (cancelled || !stillConfirmed()) return;
        const [{ initializeApp, getApps }, messagingModule] = await Promise.all([
          import('firebase/app'),
          import('firebase/messaging'),
        ]);

        if (!(await messagingModule.isSupported())) {
          return;
        }

        const config = {
          apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY!,
          authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN!,
          projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID!,
          messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID!,
          appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID!,
          measurementId: process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID,
        };

        if (!config.apiKey || !config.projectId || !config.messagingSenderId || !config.appId) {
          return;
        }

        const app = getApps()[0] ?? initializeApp(config);
        const { getMessaging, getToken, onMessage } = messagingModule;

        const swVersion = process.env.NEXT_PUBLIC_SW_VERSION || process.env.NEXT_PUBLIC_APP_VERSION || '1';
        const registration = await navigator.serviceWorker.register(`/firebase-messaging-sw.js?v=${swVersion}`);

        if (cancelled || !stillConfirmed()) return;
        const permission = await Notification.requestPermission();
        // 권한 창은 오래 열려 있을 수 있다. Firebase SDK 는 getToken 을 취소할 수 없어 호출 직전 확인이 한계다.
        if (permission !== 'granted' || cancelled || controller.signal.aborted || !stillConfirmed()) return;

        const token = await getToken(getMessaging(app), {
          serviceWorkerRegistration: registration,
          vapidKey: process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY,
        });

        if (!token || cancelled || controller.signal.aborted || !stillConfirmed()) return;

        const { createBrowserSupabaseClient } = await import('@/lib/supabase/client');
        const supabase = createBrowserSupabaseClient();

        // 프로필을 확인한 회원의 세션일 때만 등록한다. 예전처럼 SIGNED_IN 을 기다려 등록하지 않는다.
        // 새 로그인은 프로필이 로드된 뒤 이 효과가 다시 실행되어 등록한다.
        // 그 세션의 토큰을 고정해, 다른 탭이 회원을 바꿔도 확인한 회원으로만 등록한다.
        const member = await openMemberRequest(supabase, memberId, { outer: controller.signal });
        if (!member) return;
        try {
          // SDK 가 세션을 기다리는 동안에도 기록을 잃거나 정리돼 신호가 중단되면 바로 끝낸다.
          await member.race(
            supabase.functions.invoke('register-push-token', {
              body: { platform: 'web', token },
              headers: { Authorization: member.authorization },
              signal: member.signal,
            }),
          );
        } catch (error) {
          // 기록을 잃거나 정리돼 중단된 등록은 실패가 아니다.
          if (!member.signal.aborted) console.warn('[FCM] token register failed', error);
        } finally {
          member.close();
        }

        if (cancelled || controller.signal.aborted || member.signal.aborted) return;
        unsubscribeMessage = onMessage(getMessaging(app), (payload) => {
          console.log('[FCM] foreground message', payload);
        });
      } catch (error) {
        console.warn('[FCM] init failed', error);
      }
    };

    runWhenIdle(start);
    return () => {
      cancelled = true;
      controller.abort();
      stopWatch();
      unsubscribeMessage?.();
    };
  }, [shouldInitializeMessaging, memberId]);

  return null;
}
