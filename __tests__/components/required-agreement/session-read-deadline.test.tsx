/**
 * PICNIC-3353 동의 화면: 저장된 세션 읽기가 끝나지 않을 때.
 *
 * auth-js getSession 은 초기화·토큰 갱신을 기한 없이 기다릴 수 있다. 실제 readBrowserIdentity 의
 * 10초 기한이 지나면 첫 확인은 다시 시도를 보여 주고, 제출·탈퇴는 아무것도 보내지 않고 잠금을 푼다.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getSession = vi.fn();
vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({ auth: { getSession } }),
}));

const readStatus = vi.fn();
const submit = vi.fn();
vi.mock('@/lib/required-agreement/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/required-agreement/client')>();
  return { ...actual, createRequiredAgreementClient: () => ({ readStatus, submit }) };
});

vi.mock('@/lib/required-agreement/browser-transport', () => ({
  browserAgreementTransport: { rpc: vi.fn() },
}));

vi.mock('@/lib/auth/logout', () => ({ useLogout: () => vi.fn() }));

vi.mock('@/stores/languageStore', () => ({
  useLanguageStore: () => ({ t: (key: string) => key, currentLanguage: 'ko', isHydrated: true }),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams({ returnTo: '/ko/vote/12' }),
  useParams: () => ({ lang: 'ko' }),
  usePathname: () => '/ko/required-agreement',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
}));

import RequiredAgreementScreen from '@/components/client/auth/required-agreement/RequiredAgreementScreen';

const USER_1 = '11111111-1111-4111-8111-111111111111';

function jwt(claims: Record<string, unknown>) {
  const enc = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${enc({ alg: 'HS256' })}.${enc(claims)}.sig`;
}

const storedSession = {
  data: {
    session: { access_token: jwt({ sub: USER_1, session_id: 's1' }), user: { id: USER_1, email: 'fan@example.com' } },
  },
  error: null,
};
const never = () => new Promise(() => {});

const replace = vi.fn();
const fetchMock = vi.fn();
const originalLocation = window.location;

/** 가짜 타이머를 ms 만큼 돌리고 그 사이의 마이크로태스크와 렌더를 처리한다. */
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const retryButton = () => screen.queryByRole('button', { name: 'required_agreement_retry' });

async function renderRequired() {
  render(<RequiredAgreementScreen />);
  await advance(0);
  return screen.getByRole('checkbox', { name: 'required_agreement_terms_label' });
}

beforeEach(() => {
  vi.useFakeTimers();
  getSession.mockReset();
  readStatus.mockReset();
  submit.mockReset();
  replace.mockReset();
  fetchMock.mockReset();
  readStatus.mockResolvedValue({ userId: USER_1, agreed: false, terms: null, privacy: null });
  vi.stubGlobal('fetch', fetchMock);
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: { ...originalLocation, pathname: '/ko/required-agreement', search: '', replace, reload: vi.fn() },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: originalLocation });
});

describe('세션 읽기가 끝나지 않을 때', () => {
  it('첫 확인: 10초에 일시 오류와 다시 시도를 보여 주고, 상태를 읽지 않는다', async () => {
    getSession.mockImplementation(never);
    render(<RequiredAgreementScreen />);

    await advance(9_999);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(retryButton()).not.toBeInTheDocument();

    await advance(1);
    expect(screen.getByRole('alert')).toHaveTextContent('required_agreement_error_unavailable');
    expect(retryButton()).toBeEnabled();
    expect(readStatus).not.toHaveBeenCalled();
  });

  it('제출: 10초에 잠금을 풀고 제출을 보내지 않으며 일시 오류를 보여 준다', async () => {
    getSession.mockResolvedValueOnce(storedSession).mockImplementation(never);
    await renderRequired();
    fireEvent.click(screen.getByRole('checkbox', { name: 'required_agreement_terms_label' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'required_agreement_privacy_label' }));
    fireEvent.click(screen.getByRole('button', { name: 'required_agreement_submit' }));

    await advance(9_999);
    expect(screen.getByRole('button', { name: 'required_agreement_submitting' })).toBeDisabled();

    await advance(1);
    expect(submit).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'required_agreement_submitting' })).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('required_agreement_error_unavailable');

    // 잠금이 풀렸다: 다시 시도가 새 세션 읽기를 시작한다.
    const reads = getSession.mock.calls.length;
    fireEvent.click(retryButton()!);
    await advance(0);
    expect(getSession.mock.calls.length).toBe(reads + 1);
    expect(submit).not.toHaveBeenCalled();
  });

  it('본인 탈퇴: 10초에 잠금을 풀고 요청을 보내지 않으며 실패 문구를 보여 준다', async () => {
    getSession.mockResolvedValueOnce(storedSession).mockImplementation(never);
    await renderRequired();
    fireEvent.click(screen.getByRole('button', { name: 'required_agreement_withdraw_link' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'required_agreement_withdraw_ack' }));
    fireEvent.click(screen.getByRole('button', { name: 'required_agreement_withdraw_confirm' }));

    await advance(9_999);
    expect(screen.queryByText('required_agreement_withdraw_failed')).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    await advance(1);
    expect(screen.getByText('required_agreement_withdraw_failed')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    // 잠금이 풀려 다른 동작(취소)이 다시 가능하다.
    expect(screen.getByRole('button', { name: 'required_agreement_withdraw_cancel' })).toBeEnabled();
  });
});
