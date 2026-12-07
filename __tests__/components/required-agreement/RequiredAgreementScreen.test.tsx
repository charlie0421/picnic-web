/**
 * PICNIC-3353 회원 웹 필수 약관 동의 화면.
 *
 * 체크박스 두 개는 기본 해제이고 둘 다 선택했을 때만 제출한다. 제출은 한 번에 하나다.
 * 저장이 확인되면 안전한 같은 사이트 경로로 하드 이동한다. 계정이 바뀌면 입력을 버리고
 * 현재 계정의 상태를 다시 읽으며, 이전 계정의 늦은 응답은 화면을 바꾸지 않는다.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readStatus = vi.fn();
const submit = vi.fn();
vi.mock('@/lib/required-agreement/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/required-agreement/client')>();
  return { ...actual, createRequiredAgreementClient: () => ({ readStatus, submit }) };
});

const readBrowserIdentity = vi.fn();
const clearSessionIfCurrent = vi.fn();
vi.mock('@/lib/required-agreement/browser-identity', () => ({
  readBrowserIdentity: () => readBrowserIdentity(),
  clearSessionIfCurrent: (key: string) => clearSessionIfCurrent(key),
}));

vi.mock('@/lib/required-agreement/browser-transport', () => ({
  browserAgreementTransport: { rpc: vi.fn() },
}));

const logout = vi.fn();
vi.mock('@/lib/auth/logout', () => ({ useLogout: () => logout }));

vi.mock('@/stores/languageStore', () => ({
  useLanguageStore: () => ({ t: (key: string) => key, currentLanguage: 'ko', isHydrated: true }),
}));

let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  useParams: () => ({ lang: 'ko' }),
  usePathname: () => '/ko/required-agreement',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
}));

import { RequiredAgreementError } from '@/lib/required-agreement/client';
import RequiredAgreementScreen from '@/components/client/auth/required-agreement/RequiredAgreementScreen';

const USER_1 = '11111111-1111-4111-8111-111111111111';
const USER_2 = '22222222-2222-4222-8222-222222222222';
const T = '2026-12-01T09:00:00.000Z';

const identity = (userId = USER_1, sessionId = 's1', email = 'fan@example.com') => ({
  key: `${userId}:${sessionId}`,
  userId,
  accessToken: `token-${userId}-${sessionId}`,
  sessionId,
  email,
  // identityFromSession 처럼 이메일이 있으면 그것을 보여 준다.
  accountLabel: email as string | null,
});
/** 이메일을 공유하지 않은 소셜 로그인 계정. 화면은 메타데이터의 이름을 보여 준다. */
const NAME_ONLY = '피크닉 팬';
const nameOnly = (userId = USER_1, sessionId = 's1') => ({
  ...identity(userId, sessionId),
  email: null,
  accountLabel: NAME_ONLY,
});
/**
 * 이메일도 이름도 없는 Apple 계정(운영에 실제로 있다). 실제 identityFromSession 으로 만들어
 * 화면이 받는 대체 이름(제공자 · 사용자 id 앞 8자)을 그대로 쓴다.
 */
async function noNameAppleIdentity(userId = USER_2, sessionId = 's9') {
  const { identityFromSession } = await vi.importActual<typeof import('@/lib/required-agreement/browser-identity')>(
    '@/lib/required-agreement/browser-identity',
  );
  const enc = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const accessToken = `${enc({ alg: 'HS256' })}.${enc({ sub: userId, session_id: sessionId })}.sig`;
  return identityFromSession({
    access_token: accessToken,
    user: { id: userId, email: null, app_metadata: { provider: 'apple' } },
  });
}
const NO_NAME_LABEL = `Apple · ${USER_2.slice(0, 8)}`;
const pending = (userId = USER_1) => ({ userId, agreed: false, terms: null, privacy: null });
const agreed = (userId = USER_1) => ({ userId, agreed: true, terms: T, privacy: T });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const replace = vi.fn();
const reload = vi.fn();
const fetchMock = vi.fn();
const originalLocation = window.location;

function setSearch(params: Record<string, string>) {
  search = new URLSearchParams(params);
}

async function renderRequired() {
  render(<RequiredAgreementScreen />);
  return screen.findByRole('checkbox', { name: 'required_agreement_terms_label' });
}

const termsBox = () => screen.getByRole('checkbox', { name: 'required_agreement_terms_label' });
const privacyBox = () => screen.getByRole('checkbox', { name: 'required_agreement_privacy_label' });
const submitButton = () => screen.getByRole('button', { name: 'required_agreement_submit' });

beforeEach(() => {
  setSearch({ returnTo: '/ko/vote/12?tab=a' });
  readStatus.mockReset();
  submit.mockReset();
  readBrowserIdentity.mockReset();
  clearSessionIfCurrent.mockReset();
  logout.mockReset();
  replace.mockReset();
  reload.mockReset();
  fetchMock.mockReset();
  readBrowserIdentity.mockResolvedValue(identity());
  readStatus.mockResolvedValue(pending());
  clearSessionIfCurrent.mockReturnValue('cleared');
  vi.stubGlobal('fetch', fetchMock);
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: { ...originalLocation, pathname: '/ko/required-agreement', search: '', replace, reload },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: originalLocation });
});

describe('RequiredAgreementScreen', () => {
  it('처음에 두 체크박스는 해제이고, 둘 다 선택해야 제출 버튼이 켜진다', async () => {
    await renderRequired();
    expect(termsBox()).not.toBeChecked();
    expect(privacyBox()).not.toBeChecked();
    expect(submitButton()).toBeDisabled();

    fireEvent.click(termsBox());
    expect(submitButton()).toBeDisabled();
    fireEvent.click(privacyBox());
    expect(submitButton()).toBeEnabled();
    expect(screen.getByText('fan@example.com')).toBeInTheDocument();
  });

  it('제출이 확인되면 안전한 복귀 경로로 하드 이동한다', async () => {
    submit.mockResolvedValue(agreed());
    await renderRequired();
    fireEvent.click(termsBox());
    fireEvent.click(privacyBox());
    fireEvent.click(submitButton());

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/ko/vote/12?tab=a'));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][0]).toMatchObject({ key: `${USER_1}:s1`, userId: USER_1 });
    expect(submit.mock.calls[0][1]).toEqual({ termsAccepted: true, privacyAccepted: true });
    expect(typeof submit.mock.calls[0][2]?.isCurrent).toBe('function');
  });

  it('returnTo 가 외부 주소이면 언어 기본 화면으로 간다', async () => {
    setSearch({ returnTo: '//evil.example' });
    submit.mockResolvedValue(agreed());
    await renderRequired();
    fireEvent.click(termsBox());
    fireEvent.click(privacyBox());
    fireEvent.click(submitButton());
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/ko'));
  });

  it('제출 중에 다시 눌러도 제출은 한 번이고 입력이 잠긴다', async () => {
    const pendingSubmit = deferred<ReturnType<typeof agreed>>();
    submit.mockReturnValue(pendingSubmit.promise);
    await renderRequired();
    fireEvent.click(termsBox());
    fireEvent.click(privacyBox());
    fireEvent.click(submitButton());
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));

    const busyButton = screen.getByRole('button', { name: 'required_agreement_submitting' });
    expect(busyButton).toBeDisabled();
    fireEvent.click(busyButton);
    expect(termsBox()).toBeDisabled();
    expect(privacyBox()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'required_agreement_withdraw_link' })).toBeDisabled();
    expect(submit).toHaveBeenCalledTimes(1);

    await act(async () => pendingSubmit.resolve(agreed()));
    await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
  });

  it('제출 결과를 모르면 이동하지 않고 다시 시도를 보여 주며, 재확인이 동의 완료면 이동한다', async () => {
    submit.mockRejectedValue(new RequiredAgreementError('OUTCOME_UNKNOWN'));
    await renderRequired();
    fireEvent.click(termsBox());
    fireEvent.click(privacyBox());
    fireEvent.click(submitButton());

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('required_agreement_error_outcome_unknown');
    expect(replace).not.toHaveBeenCalled();

    readStatus.mockResolvedValue(agreed());
    fireEvent.click(screen.getByRole('button', { name: 'required_agreement_retry' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/ko/vote/12?tab=a'));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('동의 값 오류는 화면에 머물며 안내한다', async () => {
    submit.mockRejectedValue(new RequiredAgreementError('INVALID'));
    await renderRequired();
    fireEvent.click(termsBox());
    fireEvent.click(privacyBox());
    fireEvent.click(submitButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_error_invalid');
    expect(termsBox()).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it('포커스에서 계정이 바뀌면 체크를 지우고 새 계정의 상태를 읽는다', async () => {
    await renderRequired();
    fireEvent.click(termsBox());
    expect(termsBox()).toBeChecked();

    readBrowserIdentity.mockResolvedValue(identity(USER_2, 's9', 'other@example.com'));
    readStatus.mockResolvedValue(pending(USER_2));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => expect(readStatus).toHaveBeenLastCalledWith(expect.objectContaining({ userId: USER_2 })));
    expect(await screen.findByText('other@example.com')).toBeInTheDocument();
    expect(termsBox()).not.toBeChecked();
    expect(screen.getByText('required_agreement_error_session_changed')).toBeInTheDocument();
  });

  it('같은 계정이면 포커스에서 상태를 다시 읽지 않는다', async () => {
    await renderRequired();
    fireEvent.click(termsBox());
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(readStatus).toHaveBeenCalledTimes(1);
    expect(termsBox()).toBeChecked();
  });

  it('이전 계정의 늦은 응답은 화면을 바꾸지 않는다', async () => {
    const first = deferred<ReturnType<typeof agreed>>();
    readStatus.mockReturnValueOnce(first.promise);
    render(<RequiredAgreementScreen />);
    await waitFor(() => expect(readStatus).toHaveBeenCalledTimes(1));

    readBrowserIdentity.mockResolvedValue(identity(USER_2, 's9'));
    readStatus.mockResolvedValue(pending(USER_2));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await screen.findByRole('checkbox', { name: 'required_agreement_terms_label' });

    await act(async () => first.resolve(agreed(USER_1)));
    expect(replace).not.toHaveBeenCalled();
    expect(termsBox()).toBeInTheDocument();
  });

  it('제출 중 계정이 바뀌면 이전 계정의 제출 결과로 이동하지 않는다', async () => {
    const pendingSubmit = deferred<ReturnType<typeof agreed>>();
    submit.mockImplementation((_id, _choice, options: { isCurrent: () => boolean }) =>
      pendingSubmit.promise.then((state) => {
        if (!options.isCurrent()) throw new RequiredAgreementError('SESSION_CHANGED');
        return state;
      }),
    );
    await renderRequired();
    fireEvent.click(termsBox());
    fireEvent.click(privacyBox());
    fireEvent.click(submitButton());
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));

    readBrowserIdentity.mockResolvedValue(identity(USER_2, 's9'));
    readStatus.mockResolvedValue(pending(USER_2));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => pendingSubmit.resolve(agreed(USER_1)));

    await waitFor(() => expect(readStatus).toHaveBeenLastCalledWith(expect.objectContaining({ userId: USER_2 })));
    expect(replace).not.toHaveBeenCalled();
    expect(termsBox()).not.toBeChecked();
  });

  it('동의 화면에서 포커스 재확인 결과 세션이 없으면 로그인 화면으로 가고 제출하지 않는다', async () => {
    await renderRequired();
    fireEvent.click(termsBox());
    fireEvent.click(privacyBox());

    readBrowserIdentity.mockResolvedValue(null);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/ko/login'));
    expect(screen.queryByRole('button', { name: 'required_agreement_submit' })).not.toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
  });

  it('포커스 없이 계정이 바뀐 뒤 제출하면 이전 토큰으로 보내지 않고 체크를 지우며 안내한다', async () => {
    await renderRequired();
    fireEvent.click(termsBox());
    fireEvent.click(privacyBox());

    readBrowserIdentity.mockResolvedValue(identity(USER_2, 's9', 'other@example.com'));
    readStatus.mockResolvedValue(pending(USER_2));
    fireEvent.click(submitButton());

    expect(await screen.findByText('other@example.com')).toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
    expect(termsBox()).not.toBeChecked();
    expect(privacyBox()).not.toBeChecked();
    expect(screen.getByText('required_agreement_error_session_changed')).toBeInTheDocument();
  });

  it('세션이 없으면 로그인 화면으로 간다', async () => {
    readBrowserIdentity.mockResolvedValue(null);
    render(<RequiredAgreementScreen />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/ko/login'));
    expect(readStatus).not.toHaveBeenCalled();
  });

  it('상태 조회가 세션 오류이면 로그인 화면으로 간다', async () => {
    readStatus.mockRejectedValue(new RequiredAgreementError('SESSION'));
    render(<RequiredAgreementScreen />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/ko/login'));
  });

  it('동의를 마친 회원은 reason 이 없으면 바로 돌아간다', async () => {
    readStatus.mockResolvedValue(agreed());
    render(<RequiredAgreementScreen />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/ko/vote/12?tab=a'));
  });

  it('reason=unavailable 이고 동의 완료이면 자동으로 이동하지 않고 계속하기를 보여 준다', async () => {
    setSearch({ returnTo: '/ko/mypage', reason: 'unavailable' });
    readStatus.mockResolvedValue(agreed());
    render(<RequiredAgreementScreen />);
    const button = await screen.findByRole('button', { name: 'required_agreement_continue' });
    expect(replace).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(replace).toHaveBeenCalledWith('/ko/mypage');
  });

  it('상태 조회에 실패하면 오류와 다시 시도를 보여 준다', async () => {
    readStatus.mockRejectedValueOnce(new RequiredAgreementError('UNAVAILABLE'));
    render(<RequiredAgreementScreen />);
    expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_error_unavailable');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'required_agreement_retry' }));
    expect(await screen.findByRole('checkbox', { name: 'required_agreement_terms_label' })).toBeInTheDocument();
    expect(readStatus).toHaveBeenCalledTimes(2);
  });

  describe('상태 조회만 실패한 경우(신원 확인됨)', () => {
    it('약관·개인정보 링크와 탈퇴 입구를 보여 주고 동의 양식은 없다', async () => {
      readStatus.mockRejectedValueOnce(new RequiredAgreementError('UNAVAILABLE'));
      render(<RequiredAgreementScreen />);
      expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_error_unavailable');

      const terms = screen.getByRole('link', { name: 'required_agreement_view_terms' });
      const privacy = screen.getByRole('link', { name: 'required_agreement_view_privacy' });
      expect(terms).toHaveAttribute('href', '/ko/terms');
      expect(privacy).toHaveAttribute('href', '/ko/privacy');
      for (const link of [terms, privacy]) {
        expect(link).toHaveAttribute('target', '_blank');
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      }
      expect(screen.getByRole('button', { name: 'required_agreement_withdraw_link' })).toBeEnabled();
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'required_agreement_submit' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'required_agreement_retry' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'required_agreement_sign_out' })).toBeInTheDocument();
    });

    it('제출 결과를 모르는 화면에도 링크와 탈퇴 입구가 있고 동의 양식은 없다', async () => {
      submit.mockRejectedValue(new RequiredAgreementError('OUTCOME_UNKNOWN'));
      await renderRequired();
      fireEvent.click(termsBox());
      fireEvent.click(privacyBox());
      fireEvent.click(submitButton());
      expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_error_outcome_unknown');
      expect(screen.getByRole('link', { name: 'required_agreement_view_terms' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'required_agreement_view_privacy' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'required_agreement_withdraw_link' })).toBeEnabled();
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'required_agreement_submit' })).not.toBeInTheDocument();
    });

    it('이 상태에서도 두 단계 확인으로 탈퇴하고 로그인 화면으로 간다', async () => {
      readStatus.mockRejectedValue(new RequiredAgreementError('UNAVAILABLE'));
      fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
      render(<RequiredAgreementScreen />);
      fireEvent.click(await screen.findByRole('button', { name: 'required_agreement_withdraw_link' }));
      expect(screen.getByText('required_agreement_withdraw_warning')).toBeInTheDocument();
      const confirm = screen.getByRole('button', { name: 'required_agreement_withdraw_confirm' });
      expect(confirm).toBeDisabled();
      fireEvent.click(screen.getByRole('checkbox', { name: 'required_agreement_withdraw_ack' }));
      // 탈퇴 확인 체크만 있다. 동의 체크박스는 없다.
      expect(screen.getAllByRole('checkbox')).toHaveLength(1);
      fireEvent.click(confirm);

      await waitFor(() => expect(replace).toHaveBeenCalledWith('/ko/login'));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        userId: USER_1,
        sessionId: 's1',
        confirmation: 'DELETE_MY_ACCOUNT',
      });
      expect(clearSessionIfCurrent).toHaveBeenCalledWith(`${USER_1}:s1`);
      expect(submit).not.toHaveBeenCalled();
    });

    it('이 상태에서 탈퇴가 실패하면 실패 문구를 보여 준다', async () => {
      readStatus.mockRejectedValue(new RequiredAgreementError('UNAVAILABLE'));
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ success: false, code: 'SELF_DELETE_NOT_ALLOWED' }), { status: 403 }),
      );
      render(<RequiredAgreementScreen />);
      fireEvent.click(await screen.findByRole('button', { name: 'required_agreement_withdraw_link' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'required_agreement_withdraw_ack' }));
      fireEvent.click(screen.getByRole('button', { name: 'required_agreement_withdraw_confirm' }));
      expect(await screen.findByText('required_agreement_withdraw_failed')).toBeInTheDocument();
      expect(replace).not.toHaveBeenCalled();
    });

    // 다른 탭에서 계정을 바꾸고 돌아왔는데 새 계정의 상태 조회도 실패한 경우. 어느 계정을 탈퇴하는지 보여야 한다.
    it('계정이 바뀌고 새 계정의 조회도 실패하면 패널을 닫고, 안내와 새 계정을 보여 주며 탈퇴를 보내지 않는다', async () => {
      readStatus.mockRejectedValue(new RequiredAgreementError('UNAVAILABLE'));
      render(<RequiredAgreementScreen />);
      fireEvent.click(await screen.findByRole('button', { name: 'required_agreement_withdraw_link' }));
      const ack = screen.getByRole('checkbox', { name: 'required_agreement_withdraw_ack' });
      fireEvent.click(ack);
      expect(ack).toBeChecked();

      readBrowserIdentity.mockResolvedValue(identity(USER_2, 's9', 'other@example.com'));
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });

      await waitFor(() => expect(readStatus).toHaveBeenLastCalledWith(expect.objectContaining({ key: `${USER_2}:s9` })));
      expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_error_unavailable');
      expect(screen.queryByRole('checkbox', { name: 'required_agreement_withdraw_ack' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'required_agreement_withdraw_confirm' })).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('required_agreement_error_session_changed');
      expect(screen.getByText('required_agreement_account_label')).toBeInTheDocument();
      expect(screen.getByText('other@example.com')).toBeInTheDocument();
      expect(screen.queryByText('fan@example.com')).not.toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();

      // 다시 열면 패널 안에 탈퇴할 계정(새 계정)이 보이고 확인 체크는 해제 상태다.
      fireEvent.click(screen.getByRole('button', { name: 'required_agreement_withdraw_link' }));
      const panel = screen.getByRole('region', { name: 'required_agreement_withdraw_title' });
      expect(within(panel).getByText('required_agreement_account_label')).toBeInTheDocument();
      expect(within(panel).getByText('other@example.com')).toBeInTheDocument();
      expect(within(panel).getByRole('checkbox', { name: 'required_agreement_withdraw_ack' })).not.toBeChecked();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('조회 실패 화면은 확인한 계정을 보여 준다', async () => {
      readStatus.mockRejectedValue(new RequiredAgreementError('UNAVAILABLE'));
      render(<RequiredAgreementScreen />);
      expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_error_unavailable');
      expect(screen.getByText('required_agreement_account_label')).toBeInTheDocument();
      expect(screen.getByText('fan@example.com')).toBeInTheDocument();
      expect(screen.queryByText('required_agreement_error_session_changed')).not.toBeInTheDocument();
    });

    it('이메일도 이름도 없는 계정으로 바뀌면 안내와 함께 대체 이름을 계정 줄과 열린 탈퇴 패널에 보여 준다', async () => {
      readStatus.mockRejectedValue(new RequiredAgreementError('UNAVAILABLE'));
      render(<RequiredAgreementScreen />);
      await screen.findByRole('button', { name: 'required_agreement_withdraw_link' });

      readBrowserIdentity.mockResolvedValue(await noNameAppleIdentity());
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });

      await waitFor(() => expect(readStatus).toHaveBeenLastCalledWith(expect.objectContaining({ key: `${USER_2}:s9` })));
      expect(await screen.findByRole('status')).toHaveTextContent('required_agreement_error_session_changed');
      expect(screen.getByText('required_agreement_account_label')).toBeInTheDocument();
      expect(screen.getByText(NO_NAME_LABEL)).toBeInTheDocument();
      expect(screen.queryByText('fan@example.com')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'required_agreement_withdraw_link' }));
      const panel = screen.getByRole('region', { name: 'required_agreement_withdraw_title' });
      expect(within(panel).getByText('required_agreement_account_label')).toBeInTheDocument();
      expect(within(panel).getByText(NO_NAME_LABEL)).toBeInTheDocument();
    });

    it('이메일 없이 이름만 있는 계정은 계정 줄과 열린 탈퇴 패널에 이름을 보여 준다', async () => {
      readBrowserIdentity.mockResolvedValue(nameOnly());
      readStatus.mockRejectedValue(new RequiredAgreementError('UNAVAILABLE'));
      render(<RequiredAgreementScreen />);
      expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_error_unavailable');
      expect(screen.getByText('required_agreement_account_label')).toBeInTheDocument();
      expect(screen.getByText(NAME_ONLY)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'required_agreement_withdraw_link' }));
      const panel = screen.getByRole('region', { name: 'required_agreement_withdraw_title' });
      expect(within(panel).getByText('required_agreement_account_label')).toBeInTheDocument();
      expect(within(panel).getByText(NAME_ONLY)).toBeInTheDocument();
    });

    it('신원을 확인하지 못한 실패에는 탈퇴 입구가 없다', async () => {
      readBrowserIdentity.mockRejectedValueOnce(new Error('BROWSER_SESSION_UNAVAILABLE'));
      render(<RequiredAgreementScreen />);
      expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_error_unavailable');
      expect(screen.queryByRole('button', { name: 'required_agreement_withdraw_link' })).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'required_agreement_retry' })).toBeInTheDocument();
    });
  });

  it('비활성 계정은 제출 양식과 탈퇴 링크 없이 로그아웃만 보여 준다', async () => {
    setSearch({ reason: 'inactive' });
    readStatus.mockRejectedValue(new RequiredAgreementError('FORBIDDEN'));
    render(<RequiredAgreementScreen />);
    expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_error_inactive');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'required_agreement_submit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'required_agreement_withdraw_link' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'required_agreement_sign_out' }));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('동의 화면에서 로그아웃할 수 있다', async () => {
    await renderRequired();
    fireEvent.click(screen.getByRole('button', { name: 'required_agreement_sign_out' }));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('약관·개인정보 링크는 언어 경로를 새 탭으로 연다', async () => {
    await renderRequired();
    const terms = screen.getByRole('link', { name: 'required_agreement_view_terms' });
    const privacy = screen.getByRole('link', { name: 'required_agreement_view_privacy' });
    expect(terms).toHaveAttribute('href', '/ko/terms');
    expect(privacy).toHaveAttribute('href', '/ko/privacy');
    for (const link of [terms, privacy]) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });

  describe('본인 탈퇴', () => {
    async function openWithdraw() {
      await renderRequired();
      fireEvent.click(screen.getByRole('button', { name: 'required_agreement_withdraw_link' }));
      expect(screen.getByText('required_agreement_withdraw_warning')).toBeInTheDocument();
      return {
        ack: screen.getByRole('checkbox', { name: 'required_agreement_withdraw_ack' }),
        confirm: screen.getByRole('button', { name: 'required_agreement_withdraw_confirm' }),
      };
    }

    it('열린 패널 안에 탈퇴할 계정을 보여 준다', async () => {
      await openWithdraw();
      const panel = screen.getByRole('region', { name: 'required_agreement_withdraw_title' });
      expect(within(panel).getByText('required_agreement_account_label')).toBeInTheDocument();
      expect(within(panel).getByText('fan@example.com')).toBeInTheDocument();
    });

    it('이메일 없이 이름만 있는 계정은 동의 화면의 계정 줄과 열린 패널에 이름을 보여 준다', async () => {
      readBrowserIdentity.mockResolvedValue(nameOnly());
      await renderRequired();
      expect(screen.getByText('required_agreement_account_label')).toBeInTheDocument();
      expect(screen.getByText(NAME_ONLY)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'required_agreement_withdraw_link' }));
      const panel = screen.getByRole('region', { name: 'required_agreement_withdraw_title' });
      expect(within(panel).getByText('required_agreement_account_label')).toBeInTheDocument();
      expect(within(panel).getByText(NAME_ONLY)).toBeInTheDocument();
    });

    it('이름이 HTML 처럼 보여도 글자로 보여 준다', async () => {
      const markup = '<img src=x onerror=alert(1)>';
      readBrowserIdentity.mockResolvedValue({ ...nameOnly(), accountLabel: markup });
      await renderRequired();
      expect(screen.getByText(markup)).toBeInTheDocument();
      expect(document.querySelector('img[src="x"]')).toBeNull();
    });

    it('이메일도 이름도 없는 계정으로 바뀌면 동의 화면에 안내와 함께 대체 이름을 계정 줄과 열린 패널에 보여 준다', async () => {
      await renderRequired();
      readBrowserIdentity.mockResolvedValue(await noNameAppleIdentity());
      readStatus.mockResolvedValue(pending(USER_2));
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });
      await waitFor(() => expect(readStatus).toHaveBeenLastCalledWith(expect.objectContaining({ key: `${USER_2}:s9` })));
      await screen.findByRole('checkbox', { name: 'required_agreement_terms_label' });
      expect(screen.getByText('required_agreement_error_session_changed')).toBeInTheDocument();
      expect(screen.getByText('required_agreement_account_label')).toBeInTheDocument();
      expect(screen.getByText(NO_NAME_LABEL)).toBeInTheDocument();
      expect(screen.queryByText('fan@example.com')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'required_agreement_withdraw_link' }));
      const panel = screen.getByRole('region', { name: 'required_agreement_withdraw_title' });
      expect(within(panel).getByText('required_agreement_account_label')).toBeInTheDocument();
      expect(within(panel).getByText(NO_NAME_LABEL)).toBeInTheDocument();
    });

    it('확인 체크 전에는 탈퇴하기가 꺼져 있고, 취소하면 닫힌다', async () => {
      const { ack, confirm } = await openWithdraw();
      expect(ack).not.toBeChecked();
      expect(confirm).toBeDisabled();
      fireEvent.click(ack);
      expect(confirm).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'required_agreement_withdraw_cancel' }));
      expect(screen.queryByText('required_agreement_withdraw_warning')).not.toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('성공하면 같은 세션만 로그아웃하고 로그인 화면으로 간다', async () => {
      fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
      const { ack, confirm } = await openWithdraw();
      fireEvent.click(ack);
      fireEvent.click(confirm);

      await waitFor(() => expect(replace).toHaveBeenCalledWith('/ko/login'));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('/api/account/self-delete');
      expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
      expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
      expect(JSON.parse(init.body)).toEqual({ userId: USER_1, sessionId: 's1', confirmation: 'DELETE_MY_ACCOUNT' });
      expect(clearSessionIfCurrent).toHaveBeenCalledWith(`${USER_1}:s1`);
    });

    it('실패 응답이면 실패 문구를 보여 주고 화면에 머문다', async () => {
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ success: false, code: 'SELF_DELETE_FAILED' }), { status: 502 }),
      );
      const { ack, confirm } = await openWithdraw();
      fireEvent.click(ack);
      fireEvent.click(confirm);

      expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_withdraw_failed');
      expect(replace).not.toHaveBeenCalled();
      expect(clearSessionIfCurrent).not.toHaveBeenCalled();
      expect(termsBox()).toBeInTheDocument();
    });

    it('전송이 실패해도 화면에 머문다', async () => {
      fetchMock.mockRejectedValue(new TypeError('network'));
      const { ack, confirm } = await openWithdraw();
      fireEvent.click(ack);
      fireEvent.click(confirm);
      expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_withdraw_failed');
      expect(replace).not.toHaveBeenCalled();
    });

    it.each([
      ['다른 사용자', identity(USER_2, 's9', 'other@example.com')],
      ['같은 사용자의 다른 세션', identity(USER_1, 's2', 'fan@example.com')],
    ])('탈퇴 직전 재확인이 %s 이면 탈퇴를 요청하지 않고 확인 체크를 푼다', async (_label, other) => {
      const { ack, confirm } = await openWithdraw();
      fireEvent.click(ack);

      readBrowserIdentity.mockResolvedValue(other);
      readStatus.mockResolvedValue(pending(other.userId));
      fireEvent.click(confirm);

      await waitFor(() => expect(readStatus).toHaveBeenLastCalledWith(expect.objectContaining({ key: other.key })));
      await screen.findByRole('checkbox', { name: 'required_agreement_terms_label' });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.getByText('required_agreement_error_session_changed')).toBeInTheDocument();
      // 패널이 닫히고 확인 체크가 사라진다. 다시 탈퇴하려면 새 계정으로 다시 확인해야 한다.
      expect(screen.queryByRole('checkbox', { name: 'required_agreement_withdraw_ack' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'required_agreement_withdraw_confirm' })).not.toBeInTheDocument();
    });

    describe('탈퇴 응답 처리', () => {
      const answer = (status: number, code?: string) =>
        new Response(JSON.stringify(code ? { success: false, error: 'x', code } : { success: false }), { status });

      async function confirmWith(response: () => Promise<Response>) {
        fetchMock.mockImplementation(response);
        const { ack, confirm } = await openWithdraw();
        fireEvent.click(ack);
        fireEvent.click(confirm);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      }

      it.each([
        [401, 'UNAUTHORIZED'],
        [403, 'SELF_DELETE_REJECTED'],
      ])('%i %s 이고 세션이 남아 있지 않으면 로그인 화면으로 간다', async (status, code) => {
        await confirmWith(async () => {
          // 삭제는 됐고 이 브라우저의 세션도 사라진 경우.
          readBrowserIdentity.mockResolvedValue(null);
          return answer(status, code);
        });
        await waitFor(() => expect(replace).toHaveBeenCalledWith('/ko/login'));
        expect(clearSessionIfCurrent).not.toHaveBeenCalled();
      });

      it.each([
        [401, 'UNAUTHORIZED'],
        [403, 'SELF_DELETE_REJECTED'],
      ])('%i %s 이고 세션이 남아 있으면 신원과 상태를 다시 읽고 실패 문구를 보여 준다', async (status, code) => {
        await confirmWith(async () => answer(status, code));
        await waitFor(() => expect(readStatus).toHaveBeenCalledTimes(2));
        // 첫 확인, 탈퇴 직전 확인, 응답 뒤 재확인.
        expect(readBrowserIdentity).toHaveBeenCalledTimes(3);
        expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_withdraw_failed');
        expect(replace).not.toHaveBeenCalled();
      });

      it.each([
        [409, 'SESSION_CHANGED'],
        [403, 'SELF_ONLY'],
      ])('%i %s 이면 세션 변경 안내와 함께 다시 읽고 확인 체크를 푼다', async (status, code) => {
        await confirmWith(async () => answer(status, code));
        await waitFor(() => expect(readStatus).toHaveBeenCalledTimes(2));
        expect(await screen.findByText('required_agreement_error_session_changed')).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: 'required_agreement_withdraw_ack' })).not.toBeInTheDocument();
        expect(replace).not.toHaveBeenCalled();
        expect(clearSessionIfCurrent).not.toHaveBeenCalled();
      });

      it.each([
        ['502 SELF_DELETE_FAILED', async () => answer(502, 'SELF_DELETE_FAILED')],
        ['503', async () => answer(503, 'AUTH_UNAVAILABLE')],
        ['전송 오류', async () => Promise.reject(new TypeError('network'))],
        ['JSON 이 아닌 본문', async () => new Response('<html>bad gateway</html>', { status: 502 })],
        ['JSON 이 아닌 200 본문', async () => new Response('ok', { status: 200 })],
      ])('%s 이면 실패 문구와 새로 고침 버튼을 보여 준다', async (_label, response) => {
        await confirmWith(response);
        expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_withdraw_failed');
        const retry = screen.getByRole('button', { name: 'required_agreement_retry' });
        expect(reload).not.toHaveBeenCalled();
        fireEvent.click(retry);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(replace).not.toHaveBeenCalled();
        expect(clearSessionIfCurrent).not.toHaveBeenCalled();
        expect(readStatus).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['400 CONFIRMATION_REQUIRED', async () => answer(400, 'CONFIRMATION_REQUIRED')],
        ['403 SELF_DELETE_NOT_ALLOWED', async () => answer(403, 'SELF_DELETE_NOT_ALLOWED')],
        ['200 success 아님', async () => new Response(JSON.stringify({ success: false }), { status: 200 })],
      ])('%s 이면 실패 문구만 보여 주고 머문다', async (_label, response) => {
        await confirmWith(response);
        expect(await screen.findByRole('alert')).toHaveTextContent('required_agreement_withdraw_failed');
        expect(screen.queryByRole('button', { name: 'required_agreement_retry' })).not.toBeInTheDocument();
        expect(readStatus).toHaveBeenCalledTimes(1);
        expect(readBrowserIdentity).toHaveBeenCalledTimes(2);
        expect(replace).not.toHaveBeenCalled();
        expect(clearSessionIfCurrent).not.toHaveBeenCalled();
      });
    });

    it('패널을 열면 제목으로 포커스가 가고, 취소하면 탈퇴 링크로 돌아온다', async () => {
      await renderRequired();
      const link = screen.getByRole('button', { name: 'required_agreement_withdraw_link' });
      link.focus();
      fireEvent.click(link);
      const heading = screen.getByRole('heading', { name: 'required_agreement_withdraw_title' });
      expect(heading).toHaveFocus();
      expect(heading).toHaveAttribute('tabindex', '-1');

      fireEvent.click(screen.getByRole('button', { name: 'required_agreement_withdraw_cancel' }));
      expect(screen.getByRole('button', { name: 'required_agreement_withdraw_link' })).toHaveFocus();
    });

    it.each([
      ['empty', '이미 로그아웃됨'],
      ['unreadable', '읽지 못함'],
    ])('성공 뒤 정리 결과가 %s(%s)이면 로그인 화면으로 간다', async (result) => {
      fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
      clearSessionIfCurrent.mockReturnValue(result);
      const { ack, confirm } = await openWithdraw();
      fireEvent.click(ack);
      fireEvent.click(confirm);
      await waitFor(() => expect(replace).toHaveBeenCalledWith('/ko/login'));
      expect(clearSessionIfCurrent).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['다른 사용자', identity(USER_2, 's9', 'other@example.com')],
      ['같은 사용자의 다른 세션', identity(USER_1, 's2', 'fan2@example.com')],
    ])('성공 뒤 저장된 세션이 %s 이면 로그인으로 보내지 않고 그 신원의 상태를 다시 읽는다', async (_label, other) => {
      fetchMock.mockImplementation(async () => {
        // 탈퇴 요청이 처리되는 사이 다른 탭에서 로그인했다.
        readBrowserIdentity.mockResolvedValue(other);
        readStatus.mockResolvedValue(pending(other.userId));
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      });
      clearSessionIfCurrent.mockReturnValue('other');
      const { ack, confirm } = await openWithdraw();
      fireEvent.click(ack);
      fireEvent.click(confirm);

      await waitFor(() => expect(readStatus).toHaveBeenLastCalledWith(expect.objectContaining({ key: other.key })));
      expect(clearSessionIfCurrent).toHaveBeenCalledTimes(1);
      expect(clearSessionIfCurrent).toHaveBeenCalledWith(`${USER_1}:s1`);
      expect(await screen.findByText(other.email)).toBeInTheDocument();
      expect(screen.getByText('required_agreement_error_session_changed')).toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: 'required_agreement_withdraw_ack' })).not.toBeInTheDocument();
      expect(replace).not.toHaveBeenCalled();
      expect(logout).not.toHaveBeenCalled();
      // 화면이 다시 동작한다: 새 신원으로 탈퇴 입구가 켜져 있다.
      expect(screen.getByRole('button', { name: 'required_agreement_withdraw_link' })).toBeEnabled();
    });
  });
});
