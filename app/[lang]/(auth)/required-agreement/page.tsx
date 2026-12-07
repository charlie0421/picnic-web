import { Suspense } from 'react';
import type { Metadata } from 'next';
import { LoadingIndicator } from '@/components/client/auth/login/LoadingIndicator';
import RequiredAgreementScreen from '@/components/client/auth/required-agreement/RequiredAgreementScreen';

export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * 필수 약관 동의 화면 (PICNIC-3353). 서버에서 세션을 읽지 않는 정적 셸이다.
 * 동의 상태는 브라우저가 사용자 세션 토큰으로 직접 확인한다.
 */
export default function RequiredAgreementPage() {
  return (
    <Suspense fallback={<LoadingIndicator message='required_agreement_checking' />}>
      <RequiredAgreementScreen />
    </Suspense>
  );
}
