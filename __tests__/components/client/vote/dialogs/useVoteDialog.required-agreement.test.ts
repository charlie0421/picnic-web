/**
 * PICNIC-3353 투표 대화상자의 403 REQUIRED_AGREEMENT 처리.
 *
 * 동의하지 않은 회원이 열려 있던 화면에서 투표하면 서버는 투표를 실행하지 않고 403 으로 답한다.
 * 화면은 동의 화면으로 한 번 이동하고, 투표를 다시 보내지 않는다(Review Focus 5).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const ensureActiveMembershipMock = vi.fn(async () => false);
const redirectMock = vi.fn();
const swrFetchers = new Map<string, (url: string) => Promise<unknown>>();

vi.mock('@/stores/languageStore', () => ({
  useLanguageStore: () => ({ t: (key: string) => key, currentLanguage: 'ko' }),
}));
vi.mock('@/hooks/useWithdrawalGuard', () => ({
  useWithdrawalGuard: () => ensureActiveMembershipMock,
}));
vi.mock('@/lib/supabase/auth-provider', () => ({
  useAuth: () => ({ user: { id: 'user-1' }, isAuthenticated: true }),
}));
vi.mock('@/lib/required-agreement/handle-required-agreement', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/required-agreement/handle-required-agreement')>()),
  redirectToRequiredAgreement: (...args: unknown[]) => redirectMock(...args),
}));
vi.mock('swr', () => ({
  default: (key: string | null, fetcher: (url: string) => Promise<unknown>) => {
    if (key) swrFetchers.set(key, fetcher);
    return {
      data: { success: true, wallet: { star: '100', bonus: '0', cotton: '0', cotton_next_expires_at: null } },
      error: null,
      isLoading: false,
      mutate: vi.fn(),
    };
  },
}));

import { useVoteDialog } from '@/components/client/vote/dialogs/useVoteDialog';
import { __resetVoteRequestIdMemory } from '@/lib/wallet/vote-request-id';

const onVoteSuccess = vi.fn();
const onClose = vi.fn();
const PARAMS = { isOpen: true, voteId: 100, voteItemId: 10, onVoteSuccess, onClose };

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

beforeEach(() => {
  vi.clearAllMocks();
  swrFetchers.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.sessionStorage.clear();
  __resetVoteRequestIdMemory();
  ensureActiveMembershipMock.mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  __resetVoteRequestIdMemory();
});

describe('useVoteDialog — 필수 약관 동의', () => {
  it('제출이 403 REQUIRED_AGREEMENT 이면 동의 화면으로 한 번 가고 투표를 다시 보내지 않는다', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(403, { success: false, error: 'Required agreement is missing.', code: 'REQUIRED_AGREEMENT' }),
    );
    global.fetch = fetchMock as never;

    const { result } = renderHook(() => useVoteDialog(PARAMS));
    await act(async () => { await result.current.handleVoteSubmit(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

    expect(redirectMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/vote/submit');
    expect(result.current.voteError).toBeNull();
    expect(result.current.showSuccess).toBe(false);
    expect(onVoteSuccess).not.toHaveBeenCalled();
  });

  it('503 REQUIRED_AGREEMENT_UNAVAILABLE 은 이동하지 않고 일시 오류 문구를 보여 준다', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(503, { success: false, error: 'Could not check.', code: 'REQUIRED_AGREEMENT_UNAVAILABLE', retryable: true }),
    );
    global.fetch = fetchMock as never;

    const { result } = renderHook(() => useVoteDialog(PARAMS));
    await act(async () => { await result.current.handleVoteSubmit(); });

    expect(redirectMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.voteError).toBe('required_agreement_error_unavailable');
  });

  it.each(['/api/user/wallet', '/api/user/wallet/expiring-bonus'])(
    '잔액 조회 %s 가 403 REQUIRED_AGREEMENT 이면 동의 화면으로 간다',
    async (key) => {
      const body = { success: false, error: 'Required agreement is missing.', code: 'REQUIRED_AGREEMENT' };
      global.fetch = vi.fn().mockResolvedValue(jsonResponse(403, body)) as never;

      renderHook(() => useVoteDialog(PARAMS));
      const fetcher = swrFetchers.get(key);
      expect(fetcher).toBeDefined();
      await expect(fetcher!(key)).resolves.toEqual(body);
      expect(redirectMock).toHaveBeenCalledTimes(1);
    },
  );

  it('동의한 회원의 잔액 조회는 이동하지 않는다', async () => {
    const body = { success: true, wallet: { star: '1', bonus: '0', cotton: '0', cotton_next_expires_at: null } };
    global.fetch = vi.fn().mockResolvedValue(jsonResponse(200, body)) as never;

    renderHook(() => useVoteDialog(PARAMS));
    await expect(swrFetchers.get('/api/user/wallet')!('/api/user/wallet')).resolves.toEqual(body);
    expect(redirectMock).not.toHaveBeenCalled();
  });
});
