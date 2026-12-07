import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVotePolling } from '@/components/client/vote/detail/useVotePolling';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  markProfileConfirmed,
} from '@/lib/supabase/auth-store-profile-confirmation';
import { activeWatches } from '../helpers/profile-confirmation-watches';
import {
  getBrowserSafeTimerDelayMs,
  getVotePollingDelayMs,
} from '@/components/client/vote/detail/vote-polling-data';

const supabaseMocks = vi.hoisted(() => {
  const votePickReturns = vi.fn();
  const votePickAbortSignal = vi.fn();
  const votePickSetHeader = vi.fn();
  const votePickBuilder: Record<string, ReturnType<typeof vi.fn>> = {};
  votePickBuilder.select = vi.fn(() => votePickBuilder);
  votePickBuilder.eq = vi.fn(() => votePickBuilder);
  votePickBuilder.order = vi.fn(() => votePickBuilder);
  votePickBuilder.abortSignal = votePickAbortSignal.mockImplementation(() => votePickBuilder);
  votePickBuilder.setHeader = votePickSetHeader.mockImplementation(() => votePickBuilder);
  votePickBuilder.returns = votePickReturns;

  return {
    authGetUser: vi.fn(),
    // 개인 기록 읽기는 확인한 회원의 세션 토큰으로 고정한다(lib/supabase/member-request.ts).
    authGetSession: vi.fn(),
    from: vi.fn(() => votePickBuilder),
    votePickAbortSignal,
    votePickSetHeader,
    votePickReturns,
  };
});

vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({
    auth: { getUser: supabaseMocks.authGetUser, getSession: supabaseMocks.authGetSession },
    from: supabaseMocks.from,
  }),
}));
vi.mock('@/lib/supabase/auth-store-profile-confirmation', async (importOriginal) =>
  (await import('../helpers/profile-confirmation-watches')).withWatchCounting(await importOriginal()));

// 개인 투표 기록 읽기는 회원 프로필이 로드된 뒤에만 한다(PICNIC-3353 D12). 프로필은 인증 저장소에서 읽는다.
const authStoreMocks = vi.hoisted(() => ({
  state: { userProfile: null as { id: string } | null },
  // 프로필 판정이 저장소를 읽을 때 부른다. 판정과 요청 사이의 변화를 만들 때 쓴다.
  onRead: null as (() => void) | null,
}));
vi.mock('@/lib/supabase/auth-store', () => ({
  AuthStore: {
    getInstance: () => ({
      getState: () => {
        authStoreMocks.onRead?.();
        return authStoreMocks.state;
      },
    }),
  },
}));

const baseVote = {
  id: 295,
  start_at: '2020-01-01T00:00:00.000Z',
  stop_at: '2099-01-01T00:00:00.000Z',
} as any;

const okResponse = () =>
  new Response(JSON.stringify({ vote: { ...baseVote, vote_item: [] }, rewards: [] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const errorResponse = () =>
  new Response(JSON.stringify({ error: 'temporary' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' },
  });

const abortablePendingResponse = (_input: RequestInfo | URL, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    const rejectWithAbort = () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    };
    if (init?.signal?.aborted) {
      rejectWithAbort();
      return;
    }
    init?.signal?.addEventListener('abort', rejectWithAbort, { once: true });
  });

const renderPolling = (overrides: Record<string, unknown> = {}) =>
  renderHook(() =>
    useVotePolling({
      vote: baseVote,
      voteId: baseVote.id,
      initialItems: [],
      pollingInterval: 1000,
      enableRealtime: false,
      ...overrides,
    } as any),
  );

async function flushAsyncWork() {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
  });
}

describe('useVotePolling cost guards', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: false,
    });
    supabaseMocks.authGetUser.mockResolvedValue({ data: { user: null }, error: null });
    supabaseMocks.votePickReturns.mockResolvedValue({ data: [], error: null });
    supabaseMocks.authGetSession.mockReset().mockImplementation(async () => ({
      data: { session: { user: { id: 'user-1' }, access_token: 'token-user-1' } },
      error: null,
    }));
    authStoreMocks.state = { userProfile: null };
    authStoreMocks.onRead = null;
    clearProfileConfirmation();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(okResponse));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('caps far-future deadline timers at the browser timeout ceiling', () => {
    expect(getBrowserSafeTimerDelayMs(Number.MAX_SAFE_INTEGER)).toBe(2_147_483_647);
  });

  it('does not duplicate the SSR read immediately after mount', async () => {
    renderPolling();
    await flushAsyncWork();

    expect(fetch).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not fetch while the document is hidden and refreshes immediately when visible', async () => {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: true,
    });

    renderPolling();
    await flushAsyncWork();
    expect(fetch).not.toHaveBeenCalled();

    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: false,
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await flushAsyncWork();

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rerenders at stop_at, adds jitter after the grace period, then uses the cacheable detail URL', async () => {
    vi.setSystemTime(new Date('2026-09-26T00:00:00.000Z'));
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { result } = renderPolling({
      vote: { ...baseVote, stop_at: '2026-09-26T00:00:01.500Z' },
    });
    await flushAsyncWork();

    expect(result.current.hasReachedVoteDeadline).toBe(false);
    expect(fetch).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.hasReachedVoteDeadline).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_499);
    });
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetch).mock.calls[1]?.[0]).toBe('/api/vote/295/detail');
    expect(vi.mocked(fetch).mock.calls[1]?.[1]).toEqual({
      signal: expect.any(AbortSignal),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('skips the final refresh when mounted after the grace window', async () => {
    vi.setSystemTime(new Date('2026-09-26T00:00:10.000Z'));
    renderPolling({
      vote: { ...baseVote, stop_at: '2026-09-26T00:00:01.000Z' },
    });

    await flushAsyncWork();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(fetch).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('retries a failed final refresh with backoff and stops after success', async () => {
    vi.setSystemTime(new Date('2026-09-26T00:00:00.000Z'));
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.mocked(fetch)
      .mockImplementationOnce(errorResponse)
      .mockImplementationOnce(okResponse);
    renderPolling({
      vote: { ...baseVote, stop_at: '2026-09-26T00:00:00.500Z' },
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8500);
    });
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetch).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('caps failed final refreshes at two retries', async () => {
    vi.setSystemTime(new Date('2026-09-26T00:00:00.000Z'));
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.mocked(fetch).mockImplementation(errorResponse);
    renderPolling({
      vote: { ...baseVote, stop_at: '2026-09-26T00:00:00.500Z' },
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8500);
    });
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetch).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(fetch).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetch).toHaveBeenCalledTimes(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('retries a timed-out final refresh after backoff', async () => {
    vi.setSystemTime(new Date('2026-09-26T00:00:00.000Z'));
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.mocked(fetch)
      .mockImplementationOnce(abortablePendingResponse)
      .mockImplementationOnce(okResponse);
    renderPolling({
      vote: { ...baseVote, stop_at: '2026-09-26T00:00:00.500Z' },
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8500);
    });
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_999);
    });
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reruns an aborted final refresh after the document becomes visible', async () => {
    vi.setSystemTime(new Date('2026-09-26T00:00:00.000Z'));
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.mocked(fetch)
      .mockImplementationOnce(abortablePendingResponse)
      .mockImplementationOnce(okResponse);
    renderPolling({
      vote: { ...baseVote, stop_at: '2026-09-26T00:00:00.500Z' },
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8500);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const firstSignal = vi.mocked(fetch).mock.calls[0]?.[1]?.signal;

    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await flushAsyncWork();
    expect(firstSignal?.aborted).toBe(true);

    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: false,
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not start a chain of final refreshes when a slow poll is still running at the final-refresh time', async () => {
    vi.setSystemTime(new Date('2026-09-26T00:00:00.000Z'));
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.mocked(fetch).mockImplementation(abortablePendingResponse);
    renderPolling({ vote: { ...baseVote, stop_at: '2026-09-26T00:00:01.500Z' } });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_600);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(fetch).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('aborts a hung iteration after ten seconds, counts the failure, and backs off', async () => {
    vi.mocked(fetch).mockImplementation(abortablePendingResponse);
    const { result } = renderPolling();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    expect(result.current.pollingErrorCount).toBe(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    expect(result.current.pollingErrorCount).toBe(1);
    expect(getVotePollingDelayMs(1000, result.current.pollingErrorCount)).toBe(2000);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('increases exponential backoff after consecutive HTTP errors', async () => {
    vi.mocked(fetch).mockImplementation(errorResponse);
    const { result } = renderPolling();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await flushAsyncWork();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.current.pollingErrorCount).toBe(1);
    expect(getVotePollingDelayMs(1000, result.current.pollingErrorCount)).toBe(2000);

    await act(async () => {
      await result.current.updateVoteDataPolling();
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.current.pollingErrorCount).toBe(2);
    expect(getVotePollingDelayMs(1000, result.current.pollingErrorCount)).toBe(4000);
    expect(getVotePollingDelayMs(5000, 99)).toBe(60_000);
  });

  it('uses a user resolved after mount without restarting the polling effect', async () => {
    authStoreMocks.state = { userProfile: { id: 'user-1' } };
    markProfileConfirmed('user-1');
    let resolveUser!: (value: unknown) => void;
    supabaseMocks.authGetUser.mockReturnValue(
      new Promise((resolve) => {
        resolveUser = resolve;
      }),
    );

    renderPolling();
    await flushAsyncWork();
    expect(fetch).not.toHaveBeenCalled();

    await act(async () => {
      resolveUser({ data: { user: { id: 'user-1' } }, error: null });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetch).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(supabaseMocks.from).toHaveBeenCalledWith('vote_pick');
    expect(supabaseMocks.votePickAbortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(supabaseMocks.votePickSetHeader).toHaveBeenCalledWith('Authorization', 'Bearer token-user-1');
  });

  describe('PICNIC-3353 D12: 개인 투표 기록은 회원 프로필이 로드된 뒤에만 읽는다', () => {
    it('로그인했지만 프로필이 없으면 vote_pick 을 읽지 않고 공개 데이터는 그대로 갱신한다', async () => {
      supabaseMocks.authGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
      vi.mocked(fetch).mockImplementation(() =>
        new Response(
          JSON.stringify({ vote: { ...baseVote, vote_item: [{ id: 7, vote_total: 3 }] }, rewards: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      const { result } = renderPolling();
      await flushAsyncWork();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(result.current.voteItems.map((item) => item.id)).toEqual([7]);
      expect(result.current.lastPollingUpdate).not.toBeNull();
      expect(result.current.pollingErrorCount).toBe(0);
      expect(supabaseMocks.from).not.toHaveBeenCalled();
      expect(result.current.userVote).toBeNull();
    });

    it('다른 사용자의 프로필이 남아 있으면 vote_pick 을 읽지 않는다', async () => {
      supabaseMocks.authGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
      authStoreMocks.state = { userProfile: { id: 'user-2' } };
      renderPolling();
      await flushAsyncWork();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(supabaseMocks.from).not.toHaveBeenCalled();
    });

    it('프로필이 나중에 로드되면 다음 폴링이 개인 투표 기록을 읽는다', async () => {
      supabaseMocks.authGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
      supabaseMocks.votePickReturns.mockResolvedValue({
        data: [{ vote_item_id: 7, amount: 5, created_at: '2026-12-01T00:00:00.000Z' }],
        error: null,
      });
      const { result } = renderPolling();
      await flushAsyncWork();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(supabaseMocks.from).not.toHaveBeenCalled();

      authStoreMocks.state = { userProfile: { id: 'user-1' } };
      markProfileConfirmed('user-1');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(fetch).toHaveBeenCalledTimes(2);
      expect(supabaseMocks.from).toHaveBeenCalledTimes(1);
      expect(supabaseMocks.from).toHaveBeenCalledWith('vote_pick');
      expect(result.current.userVote).not.toBeNull();
    });

    // 기록과 상관없는 폴링 요청의 중단(시간 초과·숨김·새 요청)은 예전처럼 실패나 중단으로 센다.
    // 'success' 는 기록을 잃어 개인 기록 읽기를 건너뛰거나 멈춘 경우뿐이다.
    describe('개인 기록 읽기 중 폴링 요청 중단', () => {
      // postgrest-js 처럼 신호가 중단될 때까지 답하지 않다가, 중단되면 error 로 돌려준다.
      const answerOnlyOnAbort = () => {
        const signal = supabaseMocks.votePickAbortSignal.mock.calls.at(-1)?.[0] as AbortSignal;
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({
            data: null,
            error: { message: 'AbortError: aborted', details: '', hint: 'Request was aborted', code: '' },
          }), { once: true });
        });
      };

      beforeEach(() => {
        supabaseMocks.authGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
        authStoreMocks.state = { userProfile: { id: 'user-1' } };
        markProfileConfirmed('user-1');
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
      });

      it('개인 기록 읽기 중 시간 초과면 실패로 세고 마감 뒤 새로고침을 다시 한다', async () => {
        vi.setSystemTime(new Date('2026-09-26T00:00:00.000Z'));
        vi.spyOn(Math, 'random').mockReturnValue(0);
        supabaseMocks.votePickReturns.mockImplementationOnce(answerOnlyOnAbort);
        const { result } = renderPolling({ vote: { ...baseVote, stop_at: '2026-09-26T00:00:00.500Z' } });

        await act(async () => { await vi.advanceTimersByTimeAsync(8500); });
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(supabaseMocks.votePickReturns).toHaveBeenCalledTimes(1);

        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        expect(result.current.pollingErrorCount).toBe(1);

        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(fetch).toHaveBeenCalledTimes(2);
      });

      it('세션을 읽는 사이 시간 초과로 끊기면 개인 기록을 보내지 않고 실패로 센다', async () => {
        let resolveSession: (value: unknown) => void = () => {};
        supabaseMocks.authGetSession.mockImplementationOnce(
          () => new Promise((resolve) => { resolveSession = resolve; }),
        );
        // 마감이 지난 투표라 스스로 폴링하지 않는다. 이 시험의 요청 하나만 본다.
        vi.setSystemTime(new Date('2026-09-26T00:00:10.000Z'));
        const { result } = renderPolling({ vote: { ...baseVote, stop_at: '2026-09-26T00:00:01.000Z' } });
        await flushAsyncWork();
        let outcome: unknown;
        await act(async () => {
          void result.current.updateVoteDataPolling().then((value) => { outcome = value; });
          await vi.advanceTimersByTimeAsync(10_000);
        });
        await act(async () => {
          resolveSession({ data: { session: { user: { id: 'user-1' }, access_token: 'token-user-1' } }, error: null });
          await Promise.resolve();
        });
        await flushAsyncWork();
        expect(outcome).toBe('failed');
        expect(supabaseMocks.from).not.toHaveBeenCalled();
        expect(result.current.pollingErrorCount).toBe(1);
      });

      // SDK 의 세션 await 는 신호로 끝나지 않는다. 그 답을 기다리면 다음 공개 폴링이 멈춘다(F-A).
      it('공개 요청이 성공한 뒤 세션 읽기가 끝나지 않아도 시간 초과면 차례를 끝내고 다음 공개 폴링을 한다', async () => {
        supabaseMocks.authGetSession.mockImplementation(() => new Promise(() => {}));
        const { result } = renderPolling();
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(fetch).toHaveBeenCalledTimes(1);

        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        expect(result.current.pollingErrorCount).toBe(1);
        expect(activeWatches.count).toBe(0);

        await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(supabaseMocks.from).not.toHaveBeenCalled();
      });

      // 폴링 차례가 세션을 기다리는 동안 마감 새로고침이 시작되면, 그 차례가 끝나며 새로고침을 또 예약해
      // 두 새로고침이 서로를 끊는 고리가 생겼다. 진행 중인 마감 새로고침이 있으면 새로 예약하지 않는다.
      it('세션 읽기가 끝나지 않는 폴링 차례 중에 마감 새로고침이 시작되어도 요청 수가 늘지 않는다', async () => {
        supabaseMocks.authGetSession.mockImplementation(() => new Promise(() => {}));
        vi.setSystemTime(new Date('2026-09-26T00:00:00.000Z'));
        vi.spyOn(Math, 'random').mockReturnValue(0);
        renderPolling({ vote: { ...baseVote, stop_at: '2026-09-26T00:00:01.500Z' } });

        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(fetch).toHaveBeenCalledTimes(1);

        await act(async () => { await vi.advanceTimersByTimeAsync(8_600); });
        await act(async () => { await vi.advanceTimersByTimeAsync(100); });
        expect(fetch).toHaveBeenCalledTimes(2);

        // 마감 새로고침은 시간 초과 뒤 1초·2초 간격으로 두 번만 다시 한다.
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(fetch).toHaveBeenCalledTimes(4);
        expect(activeWatches.count).toBe(0);
      });

      it('vote_pick 읽기가 신호에도 끝나지 않으면 시간 초과에 차례를 끝내고 다음 공개 폴링을 한다', async () => {
        supabaseMocks.votePickReturns.mockImplementation(() => new Promise(() => {}));
        const { result } = renderPolling();
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(supabaseMocks.votePickReturns).toHaveBeenCalledTimes(1);

        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        expect(result.current.pollingErrorCount).toBe(1);
        expect(activeWatches.count).toBe(0);

        await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
        expect(fetch).toHaveBeenCalledTimes(2);
      });

      it('vote_pick 읽기가 끝나지 않는 동안 기록을 잃으면 이번 차례는 성공이고 다음 공개 폴링을 한다', async () => {
        supabaseMocks.votePickReturns.mockImplementation(() => new Promise(() => {}));
        const { result } = renderPolling();
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(supabaseMocks.votePickReturns).toHaveBeenCalledTimes(1);

        act(() => { clearProfileConfirmation('user-1'); });
        await flushAsyncWork();
        expect(result.current.pollingErrorCount).toBe(0);

        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(result.current.pollingErrorCount).toBe(0);
      });

      it('개인 기록 읽기 중 숨김으로 끊기면 이번 차례는 중단이다(성공이 아니다)', async () => {
        supabaseMocks.votePickReturns.mockImplementationOnce(answerOnlyOnAbort);
        const { result } = renderPolling();
        await flushAsyncWork();
        let outcome: unknown;
        await act(async () => {
          void result.current.updateVoteDataPolling().then((value) => { outcome = value; });
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(supabaseMocks.votePickReturns).toHaveBeenCalledTimes(1);
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
        await flushAsyncWork();
        expect(outcome).toBe('aborted');
        expect(result.current.pollingErrorCount).toBe(0);
        expect(result.current.userVote).toBeNull();
      });
    });

    // SDK 는 실제 전송 전에 세션을 await 한다(supabase-js lib/fetch.ts). 이 mock 은 그 틈을 둔 뒤
    // abortSignal 로 받은 신호가 중단되지 않았을 때만 "보낸다". 중단되면 postgrest-js 처럼 error 로 돌려준다.
    describe('vote_pick 전송 틈(SDK 의 세션 await)', () => {
      const sent: AbortSignal[] = [];
      let openGap: () => void = () => {};

      beforeEach(() => {
        sent.length = 0;
        openGap = () => {};
        supabaseMocks.authGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
        authStoreMocks.state = { userProfile: { id: 'user-1' } };
        markProfileConfirmed('user-1');
        vi.mocked(fetch).mockImplementation(() =>
          new Response(
            JSON.stringify({ vote: { ...baseVote, vote_item: [{ id: 7, vote_total: 3 }] }, rewards: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        supabaseMocks.votePickReturns.mockImplementation(async () => {
          const signal = supabaseMocks.votePickAbortSignal.mock.calls.at(-1)?.[0] as AbortSignal | undefined;
          await new Promise<void>((resolve) => { openGap = resolve; });
          if (signal?.aborted) {
            return {
              data: null,
              error: { message: 'AbortError: aborted', details: '', hint: 'Request was aborted', code: '' },
            };
          }
          if (signal) sent.push(signal);
          return { data: [{ vote_item_id: 7, amount: 5, created_at: '2026-12-01T00:00:00.000Z' }], error: null };
        });
      });

      async function pollOnce() {
        const view = renderPolling();
        await flushAsyncWork();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
        return view;
      }

      it('틈에서 확인 기록이 지워지면 보내지 않고, 연결 실패로 세지 않고, 적용한 공개 데이터는 그대로다', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { result } = await pollOnce();
        expect(supabaseMocks.votePickReturns).toHaveBeenCalledTimes(1);

        act(() => { clearProfileConfirmation('user-1'); });
        await act(async () => { openGap(); });
        await flushAsyncWork();

        expect(sent).toEqual([]);
        expect(error).not.toHaveBeenCalled();
        expect(result.current.connectionQuality.consecutiveErrors).toBe(0);
        expect(result.current.pollingErrorCount).toBe(0);
        expect(result.current.voteItems.map((item) => item.id)).toEqual([7]);
        expect(result.current.lastPollingUpdate).not.toBeNull();
        expect(result.current.userVote).toBeNull();
      });

      it('프로필 판정의 답과 요청 사이에 확인 기록이 지워지면 읽기를 시작하지 않는다', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        // 판정이 기록을 읽은 직후(같은 차례의 다음 마이크로태스크)에 기록이 지워진다.
        authStoreMocks.onRead = () => {
          authStoreMocks.onRead = null;
          queueMicrotask(() => clearProfileConfirmation('user-1'));
        };
        const { result } = await pollOnce();
        await act(async () => { openGap(); });
        await flushAsyncWork();

        expect(sent).toEqual([]);
        expect(error).not.toHaveBeenCalled();
        expect(result.current.connectionQuality.consecutiveErrors).toBe(0);
        expect(result.current.voteItems.map((item) => item.id)).toEqual([7]);
      });

      it('기록이 계속 있으면 한 번 보내고 본인 투표 기록을 반영한다', async () => {
        const { result } = await pollOnce();
        await act(async () => { openGap(); });
        await flushAsyncWork();

        expect(sent).toHaveLength(1);
        expect(supabaseMocks.votePickSetHeader).toHaveBeenCalledWith('Authorization', 'Bearer token-user-1');
        expect(result.current.userVote).not.toBeNull();
        expect(result.current.connectionQuality.consecutiveErrors).toBe(0);
        expect(activeWatches.count).toBe(0);
      });

      it('틈에서 기록을 잃어도 폴링 요청 자체는 중단하지 않는다', async () => {
        await pollOnce();
        const pollSignal = vi.mocked(fetch).mock.calls[0]?.[1]?.signal as AbortSignal;
        const memberSignal = supabaseMocks.votePickAbortSignal.mock.calls.at(-1)?.[0] as AbortSignal;
        act(() => { clearProfileConfirmation('user-1'); });
        expect(memberSignal.aborted).toBe(true);
        expect(pollSignal.aborted).toBe(false);
        await act(async () => { openGap(); });
        await flushAsyncWork();
      });

      it('세션이 다른 사용자면 vote_pick 을 보내지 않고 확인 기록을 지우며, 이번 차례는 성공이다', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        supabaseMocks.authGetSession.mockImplementation(async () => ({
          data: { session: { user: { id: 'user-2' }, access_token: 'token-user-2' } },
          error: null,
        }));
        const { result } = await pollOnce();
        await flushAsyncWork();

        expect(supabaseMocks.from).not.toHaveBeenCalled();
        expect(getConfirmedProfileUserId()).toBeNull();
        expect(error).not.toHaveBeenCalled();
        expect(result.current.pollingErrorCount).toBe(0);
        expect(result.current.voteItems.map((item) => item.id)).toEqual([7]);
        expect(activeWatches.count).toBe(0);
      });

      it('세션을 기다리는 사이 폴링 요청이 중단되면(숨김) 감시를 남기지 않고 보내지 않는다(m1)', async () => {
        supabaseMocks.authGetSession.mockImplementation(() => new Promise(() => {}));
        await pollOnce();
        expect(activeWatches.count).toBe(1);
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(activeWatches.count).toBe(0);
        expect(supabaseMocks.from).not.toHaveBeenCalled();
      });
    });
  });

  it('aborts a hidden in-flight request and ignores its stale failure before resuming', async () => {
    vi.mocked(fetch)
      .mockImplementationOnce(abortablePendingResponse)
      .mockImplementation(okResponse);
    const { result } = renderPolling();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    const firstSignal = vi.mocked(fetch).mock.calls[0]?.[1]?.signal;
    expect(firstSignal?.aborted).toBe(false);

    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await flushAsyncWork();
    expect(firstSignal?.aborted).toBe(true);

    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: false,
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await flushAsyncWork();

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.current.pollingErrorCount).toBe(0);
  });

  it('aborts an in-flight request and leaves no timer after unmount', async () => {
    vi.mocked(fetch).mockImplementation(abortablePendingResponse);
    const { unmount } = renderPolling();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    const signal = vi.mocked(fetch).mock.calls[0]?.[1]?.signal;

    unmount();
    expect(signal?.aborted).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
