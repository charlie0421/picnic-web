'use client';

import { useEffect, useState } from 'react';
import { NotificationInboxService } from '@/lib/data-fetching/client/notification-service';
import {
  getConfirmedProfileUserId,
  watchProfileConfirmation,
} from '@/lib/supabase/auth-store-profile-confirmation';

const INTERVAL_MS = 30_000;
// 탭이 돌아오면 visibilitychange 와 focus 가 함께 온다. 이 안에 온 focus 는 같은 일로 본다.
const FOCUS_GAP_MS = 1_000;

/**
 * 읽지 않은 알림 수. 탭이 보이는 동안만 30초마다 센다.
 * 다시 보이거나 포커스를 받으면 바로 세고, 알림을 읽으면(`notification-read`) 다시 센다.
 * 프로필을 확인한 회원만 센다(PICNIC-3353 D12). 확인 기록이 userId 를 가리키지 않으면
 * 요청을 보내지 않고, 그 사이 기록이 지워졌으면 받은 답도 버린다.
 * @param userId 셀 사람(확인 기록이 가리키는 본인). null 이면 세지 않는다.
 */
export function useUnreadNotificationCount(userId: string | null): number {
  const [counted, setCounted] = useState<{ userId: string; count: number } | null>(null);

  useEffect(() => {
    if (!userId) return;

    let pending: { at: number; outdated: boolean; request: AbortController } | null = null;
    let resumedAt = 0;
    let timer: ReturnType<typeof setInterval> | undefined;

    const drop = () => {
      pending?.request.abort();
      pending = null;
    };
    const refresh = async () => {
      if (document.visibilityState === 'hidden') return;
      // 답이 없는 요청은 다음 차례가 대신한다.
      if (pending && Date.now() - pending.at < INTERVAL_MS) return;
      drop();
      // 재로드 실패는 기록만 지우고 다시 그리기는 늦게 온다. 요청 직전에 기록을 다시 본다.
      if (getConfirmedProfileUserId() !== userId) return;
      const mine = { at: Date.now(), outdated: false, request: new AbortController() };
      pending = mine;
      // SDK 는 실제 전송 전에 세션을 await 한다. 그 틈에 기록이 지워지면 곧바로 중단하고 이 차례를 건너뛴다.
      let lost = false;
      const stopWatch = watchProfileConfirmation(userId, () => {
        lost = true;
        mine.request.abort();
        if (pending === mine) pending = null;
      });
      // 다른 이유(숨김·다음 차례·정리)로 중단돼도 감시를 멈춘다.
      mine.request.signal.addEventListener('abort', stopWatch);
      let count: number | null = null;
      try {
        count = await NotificationInboxService.getUnreadCount(userId, mine.request.signal);
      } catch (error) {
        if (!lost) console.error('읽지 않은 알림 개수 조회 실패:', error);
      } finally {
        stopWatch();
        mine.request.signal.removeEventListener('abort', stopWatch);
      }
      // 그사이 탭이 숨었거나, 다른 사람으로 바뀌었거나, 다음 차례가 대신했다
      if (pending !== mine) return;
      pending = null;
      // 기다리는 사이 확인 기록이 지워졌으면 그 답을 저장하지 않는다
      if (getConfirmedProfileUserId() !== userId) return;
      if (count !== null) setCounted({ userId, count });
      if (mine.outdated) refresh();
    };
    const follow = () => {
      clearInterval(timer);
      timer = undefined;
      drop();
      if (document.visibilityState === 'hidden') return;
      timer = setInterval(refresh, INTERVAL_MS);
      resumedAt = Date.now();
      refresh();
    };
    const onFocus = () => {
      if (Date.now() - resumedAt >= FOCUS_GAP_MS) refresh();
    };
    // 세는 동안 알림을 읽었으면 그 답은 이미 낡았다. 끝난 뒤 다시 센다.
    const onRead = () => {
      if (pending) pending.outdated = true;
      else refresh();
    };

    follow();
    document.addEventListener('visibilitychange', follow);
    window.addEventListener('focus', onFocus);
    window.addEventListener('notification-read', onRead);

    return () => {
      drop();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', follow);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('notification-read', onRead);
    };
  }, [userId]);

  // 다른 사람으로 바뀐 직후에는 이전 사람의 수를 보이지 않는다
  return counted && counted.userId === userId ? counted.count : 0;
}
