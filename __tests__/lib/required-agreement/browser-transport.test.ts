/**
 * PICNIC-3353 동의 RPC 브라우저 전송의 시간 제한.
 *
 * 응답이 오지 않으면 상태 조회는 10초, 제출은 15초 뒤 중단한다. 중단된 조회는 UNAVAILABLE(다시 시도),
 * 중단된 제출과 제출 뒤 재조회는 저장 여부를 모르는 경로(OUTCOME_UNKNOWN·MISMATCH)로 끝난다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({ rpc }),
}));

import { browserAgreementTransport } from '@/lib/required-agreement/browser-transport';
import { createRequiredAgreementClient, RequiredAgreementError } from '@/lib/required-agreement/client';

const USER_1 = '11111111-1111-4111-8111-111111111111';
const IDENTITY = { key: `${USER_1}:s1`, userId: USER_1, accessToken: 'tok-1' };
const T = '2026-12-01T09:00:00.000Z';
const AGREED = { user_id: USER_1, agreed: true, terms: T, privacy: T };

type Result = { data: unknown; error: unknown };

/** 쿼리 빌더 흉내. respond 가 없으면 끝나지 않는다(SDK 의 세션 잠금 대기처럼 신호도 보지 않는다). */
function builder(respond?: () => Result) {
  const value: Promise<Result> = respond ? Promise.resolve().then(respond) : new Promise<Result>(() => {});
  const self = {
    signal: null as AbortSignal | null,
    abortSignal(signal: AbortSignal) {
      self.signal = signal;
      return self;
    },
    setHeader() {
      return self;
    },
    then<A, B>(onFulfilled?: (v: Result) => A, onRejected?: (e: unknown) => B) {
      return value.then(onFulfilled, onRejected);
    },
  };
  return self;
}

async function settle<T>(promise: Promise<T>, ms: number) {
  const outcome = promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.advanceTimersByTimeAsync(ms);
  return outcome;
}

beforeEach(() => {
  vi.useFakeTimers();
  rpc.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('browserAgreementTransport 시간 제한', () => {
  it('상태 조회가 끝나지 않으면 10초 뒤 UNAVAILABLE 로 끝나고 요청을 중단한다', async () => {
    const pending = builder();
    rpc.mockReturnValue(pending);
    const client = createRequiredAgreementClient(browserAgreementTransport);

    let done = false;
    const read = client.readStatus(IDENTITY).finally(() => {
      done = true;
    });
    read.catch(() => {});
    await vi.advanceTimersByTimeAsync(9_999);
    expect(done).toBe(false);

    const outcome = await settle(read, 1);
    expect((outcome as { error: unknown }).error).toBeInstanceOf(RequiredAgreementError);
    expect(((outcome as { error: RequiredAgreementError }).error).kind).toBe('UNAVAILABLE');
    expect(pending.signal?.aborted).toBe(true);
  });

  it('제출이 끝나지 않으면 15초 뒤 OUTCOME_UNKNOWN 으로 끝난다', async () => {
    const pending = builder();
    rpc.mockReturnValue(pending);
    const client = createRequiredAgreementClient(browserAgreementTransport);

    let done = false;
    const sent = client.submit(IDENTITY, { termsAccepted: true, privacyAccepted: true }).finally(() => {
      done = true;
    });
    sent.catch(() => {});
    await vi.advanceTimersByTimeAsync(14_999);
    expect(done).toBe(false);

    const outcome = await settle(sent, 1);
    expect(((outcome as { error: RequiredAgreementError }).error).kind).toBe('OUTCOME_UNKNOWN');
    expect(pending.signal?.aborted).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('제출 뒤 재조회가 끝나지 않으면 10초 뒤 저장 여부를 모르는 MISMATCH 로 끝난다', async () => {
    const reread = builder();
    rpc.mockImplementation((name: string) =>
      name === 'submit_required_agreement' ? builder(() => ({ data: AGREED, error: null })) : reread,
    );
    const client = createRequiredAgreementClient(browserAgreementTransport);

    const sent = client.submit(IDENTITY, { termsAccepted: true, privacyAccepted: true });
    sent.catch(() => {});
    const outcome = await settle(sent, 10_000);
    expect(((outcome as { error: RequiredAgreementError }).error).kind).toBe('MISMATCH');
    expect(reread.signal?.aborted).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('제때 온 응답은 그대로 돌려주고 타이머를 남기지 않는다', async () => {
    rpc.mockReturnValue(builder(() => ({ data: AGREED, error: null })));
    await expect(browserAgreementTransport.rpc('get_required_agreement_status', {}, 'tok-1')).resolves.toEqual({
      data: AGREED,
      error: null,
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});
