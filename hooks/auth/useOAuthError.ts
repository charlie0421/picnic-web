'use client';

import { useEffect } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { debugLog } from '@/utils/debug';
import { useWithdrawnUserDialog } from '@/components/ui/Dialog/DialogProvider';
import { useLanguageStore } from '@/stores/languageStore';
import { useTranslationReady } from '@/hooks/useTranslationReady';

export function useOAuthError(
  mounted: boolean,
  setError: (error: string) => void,
) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const showWithdrawnUserDialog = useWithdrawnUserDialog();
  const { t } = useLanguageStore();
  // 번역이 준비되기 전의 t() 는 빈 문자열이다. 그때 처리하면 문구 없이 주소의 error 만 지워진다.
  const translationReady = useTranslationReady();

  useEffect(() => {
    if (!mounted || !translationReady) return;

    const error = searchParams.get('error');
    const errorDescription = searchParams.get('error_description');

    if (error) {
      debugLog('인증 오류 발생', { error, errorDescription });

      // 탈퇴 계정으로 로그인을 시도한 경우 — 전용 다이얼로그 표시
      if (error === 'withdrawn') {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('error');
        cleanUrl.searchParams.delete('error_description');
        router.replace(cleanUrl.toString());

        showWithdrawnUserDialog({
          title: t('error_message_withdrawal'),
          description: t('error_message_withdrawal'),
        }).catch(() => {});
        return;
      }

      const authErrorLabel = t('login_error_auth') || '인증 오류';
      let errorMessage = `${authErrorLabel}: ${decodeURIComponent(errorDescription || error)}`;

      // /api/auth/callback 이 로그인 코드를 세션으로 바꾸지 못했다(만료·재사용·검증값 없음). 다시 시도하면 된다.
      if (error === 'auth_exchange_failed') errorMessage = t('login_error_oauth_issue');

      if (error === 'bad_oauth_state') {
        errorMessage =
          t('login_error_security_cancel') ||
          '보안상의 이유로 로그인이 취소되었습니다. 브라우저를 새로고침하고 다시 시도해주세요.';
        try {
          localStorage.removeItem('auth_return_url');
          sessionStorage.clear();
        } catch (e) {
          console.warn('스토리지 정리 중 오류:', e);
        }
      }

      setError(errorMessage);

      const url = new URL(window.location.href);
      url.searchParams.delete('error');
      url.searchParams.delete('error_description');
      // router.replace 는 검색어가 바뀐 페이지를 다시 만들어 방금 띄운 문구(state)가 사라진다. 주소만 고친다.
      window.history.replaceState(null, '', url.toString());
    }
  }, [mounted, translationReady, searchParams, router, setError, showWithdrawnUserDialog, t]);
}
