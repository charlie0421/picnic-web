import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { reviewLoginEmail } from '@/lib/payment/portone-hosted/reviewer';
import styles from './review-login.module.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: '심사용 로그인 | 피크닉', robots: { index: false, follow: false } };

export default async function ReviewLogin({ params, searchParams }: {
  params: Promise<{ lang: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  if ((await params).lang !== 'ko' || !reviewLoginEmail()) notFound();
  const failed = (await searchParams).error === '1';
  return (
    <main className={styles.panel}>
      <h1>심사용 로그인</h1>
      <p>발급받은 계정으로 로그인하면 별사탕의 TEST 결제창을 확인할 수 있습니다.</p>
      <form method="post" action="/api/auth/review-login" data-sentry-block>
        <label htmlFor="review-email">이메일</label>
        <input id="review-email" name="email" type="email" autoComplete="username" required />
        <label htmlFor="review-password">비밀번호</label>
        <input id="review-password" name="password" type="password" autoComplete="current-password" required />
        {failed && <p role="alert">로그인할 수 없습니다. 심사용 이메일과 비밀번호를 확인해 주세요.</p>}
        <button type="submit">로그인</button>
      </form>
    </main>
  );
}
