'use client';

import { useEffect } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { debugLog } from '@/utils/debug';
import { useWithdrawnUserDialog } from '@/components/ui/Dialog/DialogProvider';
import { useLanguageStore } from '@/stores/languageStore';
import { useTranslationReady } from '@/hooks/useTranslationReady';
import { loginErrorPath, providerErrorReason } from '@/utils/login-error';

/** 로그인 화면에 오류와 함께 온 방문자. 탈퇴 계정은 여기서 안내하고, 나머지는 로그인 실패 화면으로 보낸다. */
export function useOAuthError(mounted: boolean) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const showWithdrawnUserDialog = useWithdrawnUserDialog();
  const { t, currentLanguage } = useLanguageStore();
  // 번역이 준비되기 전의 t() 는 빈 문자열이다. 그때 처리하면 문구 없이 주소의 error 만 지워진다.
  const translationReady = useTranslationReady();

  useEffect(() => {
    if (!mounted || !translationReady) return;

    const error = searchParams.get('error');
    if (!error) return;

    debugLog('인증 오류 발생', { error });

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

    if (error === 'bad_oauth_state') {
      try {
        localStorage.removeItem('auth_return_url');
        sessionStorage.clear();
      } catch (e) {
        console.warn('스토리지 정리 중 오류:', e);
      }
    }

    // auth_check_failed: 이전 배포의 콜백이 회원 조회에 실패했을 때 쓴 값
    const reason = error === 'auth_check_failed' ? 'check_failed' : providerErrorReason({ error, error_code: searchParams.get('error_code') });
    router.replace(loginErrorPath(reason, currentLanguage));
  }, [mounted, translationReady, searchParams, router, currentLanguage, showWithdrawnUserDialog, t]);
}
