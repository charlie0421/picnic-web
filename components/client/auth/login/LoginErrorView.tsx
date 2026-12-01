'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import LanguageSelector from '@/components/layouts/LanguageSelector';
import { LoadingIndicator } from '@/components/client/auth/login/LoadingIndicator';
import { useTranslationReady } from '@/hooks/useTranslationReady';
import { useAuth } from '@/lib/supabase/auth-provider';
import { clearBrowserAuthState } from '@/lib/supabase/storage-cleanup';
import { useLanguageStore } from '@/stores/languageStore';
import { extractUserFromJWT } from '@/utils/jwt-parser-core';
import { getSupabaseTokenFromCookies } from '@/utils/jwt-parser-source';
import { loginErrorReason } from '@/utils/login-error';

const TEXT = {
  exchange_failed: { title: 'login_failed_title', body: 'login_failed_exchange' },
  cancelled: { title: 'login_failed_cancelled_title', body: 'login_failed_cancelled' },
  check_failed: { title: 'login_failed_title', body: 'login_failed_check' },
} as const;

const RESET_LIMIT_MS = 5000;

/**
 * 이 브라우저에 남은 로그인 정보를 지운다. 서버가 두 범위의 쿠키를 만료시키고 세션을 끝낸다.
 * 서버에 닿지 못해도 브라우저가 지울 수 있는 것은 지운다.
 */
async function resetLogin(): Promise<void> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), RESET_LIMIT_MS);
  try {
    await fetch('/api/auth/logout', { method: 'POST', headers: { accept: 'application/json' }, credentials: 'same-origin', signal: limit.signal });
  } catch {
    // 아래에서 브라우저가 지운다
  } finally {
    clearTimeout(timer);
  }
  clearBrowserAuthState();
}

/** 이 화면을 연 뒤에 (다른 탭에서) 끝난 로그인이 있는가. 열 때부터 있던 것은 지우려는 대상이다. */
function loggedInSince(tokenAtOpen: string | null): boolean {
  const token = getSupabaseTokenFromCookies();
  return !!token && token !== tokenAtOpen && !!extractUserFromJWT(token);
}

export function LoginErrorView() {
  const { t, currentLanguage } = useLanguageStore();
  const translationReady = useTranslationReady();
  const { isAuthenticated, isInitialized, isLoading } = useAuth();
  const reason = loginErrorReason(useSearchParams().get('reason'));
  const [resetting, setResetting] = useState(false);
  const [tokenAtOpen] = useState(getSupabaseTokenFromCookies);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  // 번역이 준비되기 전의 t() 는 빈 문자열이다
  if (!translationReady) return <LoadingIndicator message='login_loading_text' />;

  const home = `/${currentLanguage}`;
  const login = `/${currentLanguage}/login`;
  // 로그인 여부를 알기 전에는 지우기를 보이지 않는다. 유효한 세션을 지우게 된다.
  const canReset = isInitialized && !isLoading && !isAuthenticated;
  const onReset = async () => {
    if (loggedInSince(tokenAtOpen)) {
      window.location.reload();
      return;
    }
    setResetting(true);
    await resetLogin();
    // 새 문서로 연다. 지운 로그인 상태를 기억하는 화면을 남기지 않는다. 그사이 떠난 방문자는 옮기지 않는다.
    if (here.current) window.location.assign(login);
  };

  return (
    <div className='relative min-h-screen flex flex-col items-center justify-center py-6 sm:py-10 px-4 sm:px-6 bg-white'>
      <div className='fixed top-4 right-4 z-50'>
        <LanguageSelector />
      </div>
      <div className='relative z-10 w-full max-w-sm sm:max-w-md'>
        <div className='relative bg-white p-4 sm:p-6 md:p-8 lg:p-10 rounded-xl sm:rounded-2xl md:rounded-3xl shadow-lg border border-gray-200 text-center'>
          <svg className='w-16 h-16 mx-auto text-red-500' fill='none' stroke='currentColor' viewBox='0 0 24 24' aria-hidden='true'>
            <path strokeLinecap='round' strokeLinejoin='round' strokeWidth={2} d='M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.732-.833-2.5 0L4.268 19.5c-.77.833.192 2.5 1.732 2.5z' />
          </svg>
          <div role='alert'>
            <h1 className='text-xl font-semibold text-gray-900 mb-4'>{t(TEXT[reason].title)}</h1>
            <p className='text-gray-600 mb-6'>{t(isAuthenticated ? 'login_failed_signed_in' : TEXT[reason].body)}</p>
          </div>
          {!resetting && (
            <div className='space-y-3'>
              {!isAuthenticated && (
                <Link href={login} prefetch={false} className='block w-full px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors'>
                  {t('login_failed_retry')}
                </Link>
              )}
              <Link href={home} prefetch={false} className='block w-full px-4 py-2 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition-colors'>
                {t('login_home_button')}
              </Link>
            </div>
          )}
          {(resetting || canReset) && (
            <div className='mt-8'>
              <p className='text-gray-800 font-semibold'>{t('login_failed_reset_title')}</p>
              <p className='text-gray-600 text-sm mb-4'>{t('login_failed_reset_text')}</p>
              <button type='button' onClick={onReset} disabled={resetting} className='font-semibold text-blue-600 hover:underline'>
                {t(resetting ? 'login_failed_resetting' : 'login_failed_reset_button')}
              </button>
            </div>
          )}
          <p className='text-gray-500 text-xs mt-6'>
            {t('login_failed_code')}: {reason}
          </p>
        </div>
      </div>
    </div>
  );
}
