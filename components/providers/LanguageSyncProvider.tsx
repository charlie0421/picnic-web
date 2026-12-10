'use client';

import { useEffect, useLayoutEffect, useState, memo, useMemo, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { useLanguageStore } from '@/stores/languageStore';
import { Language, settings } from '@/config/settings';
import { useGlobalLoading } from '@/contexts/GlobalLoadingContext';
import { replaySignals } from '@/lib/sentry/replay/signals';
import { getConfirmedProfileUserId } from '@/lib/supabase/auth-store-profile-confirmation';
import { createMemberRequestDeadline, openMemberRequest, type MemberRequest } from '@/lib/supabase/member-request';
type IdleCallback = () => void;

const runWhenIdle = (callback: IdleCallback) => {
  let cancelled = false;
  const run = () => { if (!cancelled) callback(); };
  if (typeof window === 'undefined') {
    const timer = setTimeout(run, 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }

  const ric = (window as typeof window & { requestIdleCallback?: (cb: IdleCallback) => number })
    .requestIdleCallback;

  if (typeof ric === 'function') {
    const handle = ric(run);
    return () => {
      cancelled = true;
      if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(handle);
    };
  } else {
    const timer = setTimeout(run, 600);
    return () => { cancelled = true; clearTimeout(timer); };
  }
};

interface LanguageSyncProviderProps {
  children: React.ReactNode;
  initialLanguage?: string;
}

/**
 * URL 경로에서 언어 코드 추출
 */
function extractLanguageFromPath(pathname: string): Language {
  const segments = pathname.split('/').filter(Boolean);
  const firstSegment = segments[0];
  
  if (firstSegment && settings.languages.supported.includes(firstSegment as Language)) {
    return firstSegment as Language;
  }
  
  return settings.languages.default;
}

/**
 * 개발용 디버그 정보 컴포넌트
 * hydration mismatch를 방지하기 위해 완전히 준비된 후에만 표시
 */
const ENABLE_LANGUAGE_DEBUG =
  process.env.NEXT_PUBLIC_ENABLE_LANGUAGE_DEBUG === 'true';

function DebugInfo({ 
  mounted, 
  isHydrated, 
  isLoading, 
  isTranslationReady, 
  currentLanguage 
}: {
  mounted: boolean;
  isHydrated: boolean;
  isLoading: boolean;
  isTranslationReady: boolean;
  currentLanguage: Language;
}) {
  if (!ENABLE_LANGUAGE_DEBUG) return null;

  return (
    <div className="fixed bottom-4 right-4 bg-black bg-opacity-75 text-white p-3 rounded text-xs z-50">
      <p>Mounted: {mounted ? '✅' : '❌'}</p>
      <p>Hydrated: {isHydrated ? '✅' : '❌'}</p>
      <p>Loading: {isLoading ? '🔄' : '✅'}</p>
      <p>Translation Ready: {isTranslationReady ? '✅' : '❌'}</p>
      {/* hydration 완료 후에만 언어 표시하여 mismatch 방지 */}
      {mounted && isHydrated && (
        <p>Current Lang: {currentLanguage}</p>
      )}
    </div>
  );
}

/**
 * 언어 동기화 Provider - 번역 동기화만 담당
 * 각 페이지의 Suspense fallback이 로딩 UI를 처리하도록 함
 */
const LanguageSyncProviderComponent = memo(function LanguageSyncProviderInternal({ 
  children, 
  initialLanguage 
}: LanguageSyncProviderProps) {
  const pathname = usePathname();
  const { 
    isHydrated, 
    currentLanguage, 
    setHydrated, 
    syncLanguageWithPath,
    loadTranslations,
    isTranslationLoaded,
    translations,
    isLoading,
    setCurrentLang
  } = useLanguageStore();
  
  const [mounted, setMounted] = useState(false);
  const initialStoreLanguage = useRef(currentLanguage);
  const hasDetectedDeviceLanguage = useRef(false);
  const [deviceLanguageSettled, setDeviceLanguageSettled] = useState(false);
  const { isLoading: overlayLoading } = useGlobalLoading();

  // 현재 언어의 번역이 준비되었는지 확인
  const isTranslationReady = useMemo(() => {
    return isTranslationLoaded[currentLanguage] && 
           translations[currentLanguage] && 
           Object.keys(translations[currentLanguage]).length > 0;
  }, [isTranslationLoaded, translations, currentLanguage]);

  // 컴포넌트 마운트 감지
  useEffect(() => {
    setMounted(true);
  }, []);

  // 처음 실행 시 디바이스 언어 감지 및 DB 업데이트
  useEffect(() => {
    if (!mounted || !isHydrated || hasDetectedDeviceLanguage.current) return;
    
    const detectAndUpdateDeviceLanguage = async () => {
      // Claim the decision before awaiting profile sync. Older idle callbacks
      // must not change the language after Replay has observed it as settled.
      if (hasDetectedDeviceLanguage.current) return;
      hasDetectedDeviceLanguage.current = true;
      try {
        // 쿠키나 로컬 스토리지에 저장된 언어가 있는지 확인
        const cookieMatch = typeof document !== 'undefined' 
          ? document.cookie.match(/(?:^|; )locale=([^;]+)/)
          : null;
        const savedLanguage = cookieMatch ? cookieMatch[1] : null;
        
        // 저장된 언어가 없는 첫 방문에만 디바이스 언어를 감지한다. 저장값이 기본 언어(en)일 때도 감지하면
        // 영어를 고른 사용자의 쿠키가 방문마다 기기 언어로 되돌아간다.
        if (!savedLanguage) {
          const deviceLanguage = navigator.language || (navigator as any).userLanguage;
          const deviceLangCode = deviceLanguage.split('-')[0].toLowerCase();
          
          // 지원되는 언어인지 확인
          let detectedLanguage: Language | null = null;
          
          if (settings.languages.supported.includes(deviceLangCode as Language)) {
            detectedLanguage = deviceLangCode as Language;
          } else if (deviceLanguage.toLowerCase().startsWith('zh')) {
            // 중국어 처리
            if (deviceLanguage.toLowerCase().includes('tw') || deviceLanguage.toLowerCase().includes('hk')) {
              detectedLanguage = 'zh-tw';
            } else {
              detectedLanguage = 'zh-cn';
            }
          }
          
          if (detectedLanguage && (detectedLanguage !== currentLanguage
            || detectedLanguage !== initialStoreLanguage.current)) {
            // Preserve the initial decision's persistence when hydration already
            // selected this language, including the original same-language no-op.
            if (detectedLanguage !== currentLanguage) setCurrentLang(detectedLanguage);
            
            // 쿠키에 저장
            if (typeof document !== 'undefined') {
              document.cookie = `locale=${detectedLanguage}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
            }
            
            // user_profiles.language 업데이트 (로그인한 사용자인 경우에만)
            // 확인 기록을 잃어 쓰기를 멈췄거나 건너뛰었으면 실패가 아니다.
            let member: MemberRequest | null = null;
            let deadline: ReturnType<typeof createMemberRequestDeadline> | null = null;
            try {
              const { createBrowserSupabaseClient } = await import('@/lib/supabase/client');
              const supabase = createBrowserSupabaseClient();
              const { data: { user } } = await supabase.auth.getUser();

              // 필수 약관 동의 전에는 프로필에 쓰지 않는다(PICNIC-3353, D12). 프로필이 로드됐으면 동의한 회원이다.
              // 이 시점에는 프로필 요청이 보통 아직 진행 중이다. 한 번의 스냅숏으로 판정하면 쓰기를 건너뛰고
              // locale 쿠키가 이미 생겨 다시 시도하지 않으므로, 저장소의 로드 함수(진행 중 요청 재사용)로 기다린다.
              let isConfirmedMember = false;
              if (user) {
                const { AuthStore } = await import('@/lib/supabase/auth-store');
                const store = AuthStore.getInstance();
                const cached = store.getState().userProfile;
                const profile = cached?.id === user.id ? cached : await store.loadUserProfile(user.id);
                // 같은 id 라도 API 성공 응답으로 확인된 프로필만 동의 증거다(개발 환경 가짜 프로필 제외).
                isConfirmedMember = profile?.id === user.id && getConfirmedProfileUserId() === user.id;
              }
              if (user && isConfirmedMember) {
                // 언어 코드 정규화 (zh-cn -> zh, zh-tw -> zh-TW 등)
                let normalizedLanguage: string = detectedLanguage;
                if (detectedLanguage === 'zh-cn') {
                  normalizedLanguage = 'zh';
                } else if (detectedLanguage === 'zh-tw') {
                  normalizedLanguage = 'zh-TW';
                }
                
                // 확인한 회원의 세션 토큰으로만 쓴다. 기록을 잃으면 곧바로 중단하고 조용히 건너뛴다.
                // 세션 읽기나 SDK 의 토큰 await 가 끝나지 않아도 감시가 남지 않게 상한을 둔다.
                deadline = createMemberRequestDeadline();
                member = await openMemberRequest(supabase, user.id, { outer: deadline.signal });
                if (member) {
                  // SDK 가 세션을 기다리는 동안에도 상한이나 기록 손실로 신호가 중단되면 바로 이어 간다.
                  // 중단은 아래 catch 에서 경고 없이 넘긴다.
                  const { error } = await member.race<{ error: unknown }>(
                    (supabase as any)
                      .from('user_profiles')
                      .update({ language: normalizedLanguage })
                      .eq('id', user.id)
                      .abortSignal(member.signal)
                      .setHeader('Authorization', member.authorization),
                  );

                  if (error && !member.signal.aborted) {
                    console.warn('Failed to update user_profiles.language (device detection):', error);
                  }
                }
              }
            } catch (error) {
              if (!member?.signal.aborted) console.warn('Failed to update user_profiles.language (device detection):', error);
            } finally {
              member?.close();
              deadline?.clear();
            }
          }
        }
        
      } catch (error) {
        console.warn('Failed to detect device language:', error);
      } finally {
        setDeviceLanguageSettled(true);
      }
    };
    
    return runWhenIdle(detectAndUpdateDeviceLanguage);
  }, [mounted, isHydrated, currentLanguage, setCurrentLang]);

  // 서버에서 전달된 initialLanguage로 초기화 (hydration mismatch 방지)
  useEffect(() => {
    if (mounted && !isHydrated && initialLanguage && initialLanguage !== currentLanguage) {
      // initialLanguage가 유효한 Language인지 검증
      const validLanguage = settings.languages.supported.includes(initialLanguage as Language) 
        ? initialLanguage as Language 
        : settings.languages.default;
      
      setCurrentLang(validLanguage);
    }
  }, [mounted, isHydrated, initialLanguage, currentLanguage, setCurrentLang]);

  // 클라이언트 hydration 처리
  // store 는 skipHydration: true 라 import-time 에 persist 가 적용되지 않는다.
  // mount 직후 rehydrate 를 명시적으로 호출해 localStorage 값을 store 에 반영한다.
  // (이 시점은 첫 hydration render 가 끝난 직후라 SSR/CSR mismatch 가 발생하지 않음.)
  useEffect(() => {
    if (mounted && !isHydrated) {
      const rehydrate = (useLanguageStore as unknown as {
        persist?: { rehydrate: () => void | Promise<void> };
      }).persist?.rehydrate;
      if (typeof rehydrate === 'function') {
        Promise.resolve(rehydrate()).finally(() => setHydrated(true));
      } else {
        setHydrated(true);
      }
    }
  }, [mounted, isHydrated, setHydrated]);

  // 경로 변경 시 언어 동기화 (hydration 후에만)
  useEffect(() => {
    if (mounted && isHydrated) {
      syncLanguageWithPath();
    }
  }, [mounted, isHydrated, pathname, syncLanguageWithPath]);

  // 번역 로딩
  useEffect(() => {
    if (mounted && isHydrated && !isTranslationReady && !isLoading) {
      loadTranslations(currentLanguage);
    }
  }, [mounted, isHydrated, isTranslationReady, isLoading, currentLanguage, loadTranslations]);

  // 번역 로딩 중일 때 GlobalLoading 표시
  const prevIsLoadingRef = useRef(false);
  useEffect(() => {
    if (typeof window === 'undefined') return;

    // 로딩 상태가 변경되었을 때만 이벤트 발생
    if (isLoading && !prevIsLoadingRef.current) {
      window.dispatchEvent(new CustomEvent('startGlobalLoading', { detail: { source: 'translation-loading' } }));
    } else if (!isLoading && prevIsLoadingRef.current) {
      window.dispatchEvent(new CustomEvent('stopGlobalLoading', { detail: { source: 'translation-loading' } }));
    }

    prevIsLoadingRef.current = isLoading;
  }, [isLoading]);

  // Publish only after React commits the translated page and removes its overlay.
  // A later loading phase, language change or unmount closes this document.
  const replayLanguageReady = Boolean(mounted && isHydrated && deviceLanguageSettled
    && isTranslationReady && !isLoading && !overlayLoading);
  useLayoutEffect(() => {
    replaySignals.setLanguageReady(replayLanguageReady);
    return () => replaySignals.setLanguageReady(false);
  }, [replayLanguageReady, currentLanguage]);

  // 준비되지 않은 경우 null 반환 → 각 페이지의 Suspense fallback이 표시됨
  return (
    <>
      {children}
      <DebugInfo 
        mounted={mounted}
        isHydrated={isHydrated}
        isLoading={isLoading}
        isTranslationReady={isTranslationReady}
        currentLanguage={currentLanguage}
      />
    </>
  );
});

LanguageSyncProviderComponent.displayName = 'LanguageSyncProvider';

export { LanguageSyncProviderComponent as LanguageSyncProvider };
