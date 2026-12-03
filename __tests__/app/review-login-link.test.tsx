import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from '@/app/[lang]/(auth)/login/page';

vi.mock('@/lib/supabase/auth-provider', () => ({
  useAuth: () => ({ isInitialized: true, isAuthenticated: false, isLoading: false }),
}));
vi.mock('@/stores/languageStore', () => ({
  useLanguageStore: () => ({ currentLanguage: 'ko', t: (key: string) => key }),
}));
vi.mock('@/hooks/auth/useEnvironmentCheck', () => ({ useEnvironmentCheck: () => false }));
vi.mock('@/hooks/auth/useOAuthError', () => ({ useOAuthError: () => {} }));
vi.mock('@/components/layouts/LanguageSelector', () => ({ default: () => null }));
vi.mock('@/components/client/auth/SocialLoginButtons', () => ({
  SocialLoginButtons: () => <button>Google로 로그인</button>,
}));

describe('일반 로그인 화면의 심사용 로그인 링크', () => {
  beforeEach(() => {
    vi.stubEnv('PORTONE_REVIEW_LOGIN_EMAIL', 'fixture@example.invalid');
    vi.stubEnv('PORTONE_REVIEWER_USER_ID', 'fixture-id');
    vi.stubEnv('PORTONE_REVIEW_TEST_CHANNEL_KEY', 'fixture-channel');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('로그인 전 심사용 이메일 양식으로 이동할 수 있다', () => {
    render(<LoginPage />);
    expect(screen.getByRole('link', { name: '심사용 로그인' })).toHaveAttribute('href', '/ko/review-login');
    expect(screen.getByRole('button', { name: 'Google로 로그인' })).toBeVisible();
  });

  it.each(['PORTONE_REVIEW_LOGIN_EMAIL', 'PORTONE_REVIEWER_USER_ID', 'PORTONE_REVIEW_TEST_CHANNEL_KEY'])(
    '%s 설정을 해제하면 소셜 로그인만 표시한다', (key) => {
      vi.stubEnv(key, '');
      render(<LoginPage />);
      expect(screen.queryByRole('link', { name: '심사용 로그인' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Google로 로그인' })).toBeVisible();
    },
  );
});
