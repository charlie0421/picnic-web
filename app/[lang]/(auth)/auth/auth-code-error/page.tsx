import { redirect } from 'next/navigation';
import { loginErrorPath } from '@/utils/login-error';

/**
 * 2026-12-01 전의 콜백이 실패한 로그인을 보내던 주소(그때는 404). 열어 둔 탭과 옛 배포가 아직 쓴다.
 * next.config 의 리다이렉트는 쿼리(제공자의 오류 내용)를 그대로 옮기므로 페이지가 보낸다.
 */
export default async function AuthCodeErrorPage({ params }: { params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  redirect(loginErrorPath('exchange_failed', lang));
}
