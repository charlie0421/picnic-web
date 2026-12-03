import { Suspense } from 'react';
import type { Metadata } from 'next';
import { LoadingIndicator } from '@/components/client/auth/login/LoadingIndicator';
import { LoginErrorView } from '@/components/client/auth/login/LoginErrorView';

export const metadata: Metadata = { robots: { index: false, follow: false } };

/** 로그인에 실패했을 때의 화면. 실패하는 모든 경로가 여기로 온다(utils/login-error.ts). */
export default function LoginErrorPage() {
  return (
    <Suspense fallback={<LoadingIndicator message='login_loading_text' />}>
      <LoginErrorView />
    </Suspense>
  );
}
