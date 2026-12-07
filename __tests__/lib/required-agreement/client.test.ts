/**
 * PICNIC-3353 필수 약관 동의 브라우저 클라이언트.
 *
 * 고정 서버 계약: get_required_agreement_status() 와
 * submit_required_agreement(p_terms_accepted, p_privacy_accepted) 는 모두
 * { user_id, agreed, terms, privacy } 를 돌려준다. 제출 뒤에는 같은 현재 사용자,
 * 두 시각, agreed 를 확인하고 독립 재조회 결과와 비교한다(Review Focus 1·2).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  createRequiredAgreementClient,
  RequiredAgreementError,
  requiredAgreementErrorKind,
  type RequiredAgreementErrorKind,
} from '@/lib/required-agreement/client';
import { AgreementContractError } from '@/lib/required-agreement/contract';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const T1 = '2026-12-01T09:00:00.000Z';
const T2 = '2026-12-01T09:00:01.000Z';
const identity = { key: `${USER_ID}:s1`, userId: USER_ID, accessToken: 'token-1' };
const BOTH = { termsAccepted: true, privacyAccepted: true };

type Reply = { data: unknown; error: unknown };

function transport(results: Array<Reply | Error>) {
  const rpc = vi.fn(async (_name: string, _params: Record<string, unknown>, _token: string): Promise<Reply> => {
    const next = results.shift();
    if (!next) throw new Error('no more results');
    if (next instanceof Error) throw next;
    return next;
  });
  return { rpc };
}

const state = (overrides: Record<string, unknown> = {}): Reply => ({
  data: { user_id: USER_ID, agreed: true, terms: T1, privacy: T1, ...overrides },
  error: null,
});
const fail = (code: string): Reply => ({ data: null, error: { code, message: `raw ${code}` } });

async function kindOf(promise: Promise<unknown>): Promise<RequiredAgreementErrorKind> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(RequiredAgreementError);
    return (error as RequiredAgreementError).kind;
  }
  throw new Error('expected rejection');
}

describe('readStatus', () => {
  it('세션 토큰으로 상태 RPC 를 부르고 결과를 돌려준다', async () => {
    const t = transport([state({ agreed: false, terms: null, privacy: null })]);
    const result = await createRequiredAgreementClient(t).readStatus(identity);
    expect(t.rpc).toHaveBeenCalledWith('get_required_agreement_status', {}, 'token-1');
    expect(result).toEqual({ userId: USER_ID, agreed: false, terms: null, privacy: null });
  });

  it('다른 사용자의 상태는 SESSION_CHANGED 이다', async () => {
    const t = transport([state({ user_id: OTHER_ID })]);
    expect(await kindOf(createRequiredAgreementClient(t).readStatus(identity))).toBe('SESSION_CHANGED');
  });

  it.each([
    ['일시 오류', fail('57014'), 'UNAVAILABLE'],
    ['재시도 코드', fail('40001'), 'UNAVAILABLE'],
    ['전송 예외', new TypeError('Failed to fetch'), 'UNAVAILABLE'],
    ['만료된 JWT', fail('PGRST303'), 'SESSION'],
    ['JWT 해석 실패', fail('PGRST301'), 'SESSION'],
    ['익명 요청', fail('PGRST302'), 'SESSION'],
    ['인증 거절', fail('28000'), 'SESSION'],
    ['권한 거절', fail('42501'), 'FORBIDDEN'],
    ['RPC 없음', fail('PGRST202'), 'NOT_INSTALLED'],
    ['형식 오류', { data: { agreed: true }, error: null }, 'CONTRACT'],
  ] as const)('%s → %s', async (_label, reply, expected) => {
    const t = transport([reply as Reply | Error]);
    expect(await kindOf(createRequiredAgreementClient(t).readStatus(identity))).toBe(expected);
  });
});

describe('submit', () => {
  it('명시적 두 동의를 그대로 보내고, 독립 재조회가 같을 때만 성공한다', async () => {
    const t = transport([state(), state()]);
    const result = await createRequiredAgreementClient(t).submit(identity, BOTH);
    expect(t.rpc).toHaveBeenNthCalledWith(
      1,
      'submit_required_agreement',
      { p_terms_accepted: true, p_privacy_accepted: true },
      'token-1',
    );
    expect(t.rpc).toHaveBeenNthCalledWith(2, 'get_required_agreement_status', {}, 'token-1');
    expect(t.rpc).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ userId: USER_ID, agreed: true, terms: T1, privacy: T1 });
  });

  it('같은 순간의 다른 표기는 같은 저장 결과로 본다', async () => {
    const t = transport([state(), state({ terms: '2026-12-01T09:00:00+00:00' })]);
    await expect(createRequiredAgreementClient(t).submit(identity, BOTH)).resolves.toMatchObject({ agreed: true });
  });

  it.each([
    { termsAccepted: true, privacyAccepted: false },
    { termsAccepted: false, privacyAccepted: true },
    { termsAccepted: false, privacyAccepted: false },
    { termsAccepted: 'true', privacyAccepted: true },
    { termsAccepted: 1, privacyAccepted: 1 },
  ])('두 값 중 하나라도 true 가 아니면(%j) INVALID 이고 RPC 를 부르지 않는다', async (choice) => {
    const t = transport([]);
    const client = createRequiredAgreementClient(t);
    expect(await kindOf(client.submit(identity, choice as never))).toBe('INVALID');
    expect(t.rpc).not.toHaveBeenCalled();
  });

  it('제출 전에 isCurrent() 가 false 면 RPC 를 부르지 않는다', async () => {
    const t = transport([state(), state()]);
    const kind = await kindOf(createRequiredAgreementClient(t).submit(identity, BOTH, { isCurrent: () => false }));
    expect(kind).toBe('SESSION_CHANGED');
    expect(t.rpc).not.toHaveBeenCalled();
  });

  it('제출 응답을 기다리는 동안 isCurrent() 가 false 가 되면 SESSION_CHANGED 이고 재조회하지 않는다', async () => {
    const t = transport([state(), state()]);
    let current = true;
    t.rpc.mockImplementationOnce(async () => {
      current = false;
      return state();
    });
    const kind = await kindOf(
      createRequiredAgreementClient(t).submit(identity, BOTH, { isCurrent: () => current }),
    );
    expect(kind).toBe('SESSION_CHANGED');
    expect(t.rpc).toHaveBeenCalledTimes(1);
  });

  it('재조회를 기다리는 동안 계정이 바뀌면 SESSION_CHANGED 이다', async () => {
    let current = true;
    const t = transport([]);
    t.rpc.mockImplementationOnce(async () => state());
    t.rpc.mockImplementationOnce(async () => {
      current = false;
      return state();
    });
    const kind = await kindOf(
      createRequiredAgreementClient(t).submit(identity, BOTH, { isCurrent: () => current }),
    );
    expect(kind).toBe('SESSION_CHANGED');
  });

  it('제출 응답이 다른 사용자면 SESSION_CHANGED 이고 재조회하지 않는다', async () => {
    const t = transport([state({ user_id: OTHER_ID }), state()]);
    expect(await kindOf(createRequiredAgreementClient(t).submit(identity, BOTH))).toBe('SESSION_CHANGED');
    expect(t.rpc).toHaveBeenCalledTimes(1);
  });

  it('제출 응답이 불완전하면 성공으로 보지 않는다', async () => {
    const t = transport([state({ privacy: null }), state()]);
    expect(await kindOf(createRequiredAgreementClient(t).submit(identity, BOTH))).toBe('CONTRACT');
  });

  it('제출 RPC 가 예외를 던지면 OUTCOME_UNKNOWN 이다', async () => {
    const t = transport([new TypeError('Failed to fetch')]);
    expect(await kindOf(createRequiredAgreementClient(t).submit(identity, BOTH))).toBe('OUTCOME_UNKNOWN');
  });

  it('제출의 알 수 없는 오류는 OUTCOME_UNKNOWN 이다', async () => {
    const t = transport([fail('57014')]);
    expect(await kindOf(createRequiredAgreementClient(t).submit(identity, BOTH))).toBe('OUTCOME_UNKNOWN');
  });

  it.each([
    ['22023', 'INVALID'],
    ['PGRST202', 'NOT_INSTALLED'],
    ['42501', 'FORBIDDEN'],
    ['PGRST303', 'SESSION'],
  ] as const)('제출 오류 %s → %s', async (code, expected) => {
    const t = transport([fail(code)]);
    expect(await kindOf(createRequiredAgreementClient(t).submit(identity, BOTH))).toBe(expected);
    expect(t.rpc).toHaveBeenCalledTimes(1);
  });

  it('재조회 결과가 제출 결과와 다르면 MISMATCH 이다', async () => {
    const t = transport([state(), state({ privacy: T2 })]);
    expect(await kindOf(createRequiredAgreementClient(t).submit(identity, BOTH))).toBe('MISMATCH');
  });

  it('재조회가 미동의면 MISMATCH 이다', async () => {
    const t = transport([state(), state({ agreed: false, terms: null, privacy: null })]);
    expect(await kindOf(createRequiredAgreementClient(t).submit(identity, BOTH))).toBe('MISMATCH');
  });

  it.each([
    ['일시 오류', fail('57014')],
    ['전송 예외', new TypeError('Failed to fetch')],
    ['형식 오류', { data: [], error: null }],
  ])('재조회가 실패하면(%s) MISMATCH 이다', async (_label, reread) => {
    const t = transport([state(), reread as Reply | Error]);
    expect(await kindOf(createRequiredAgreementClient(t).submit(identity, BOTH))).toBe('MISMATCH');
  });
});

describe('RequiredAgreementError', () => {
  it.each([
    ['UNAVAILABLE', true],
    ['OUTCOME_UNKNOWN', true],
    ['MISMATCH', true],
    ['CONTRACT', true],
    ['SESSION_CHANGED', true],
    ['SESSION', false],
    ['FORBIDDEN', false],
    ['INVALID', false],
    ['NOT_INSTALLED', false],
  ] as const)('%s.retryable = %s', (kind, retryable) => {
    expect(new RequiredAgreementError(kind).retryable).toBe(retryable);
  });

  it('메시지에 DB 원문을 싣지 않는다', async () => {
    const t = transport([{ data: null, error: { code: '57014', message: 'canceling statement user@example.com' } }]);
    try {
      await createRequiredAgreementClient(t).readStatus(identity);
      throw new Error('expected rejection');
    } catch (error) {
      expect((error as Error).message).not.toContain('user@example.com');
      expect((error as Error).message).not.toContain('canceling');
    }
  });
});

describe('requiredAgreementErrorKind', () => {
  it('RequiredAgreementError 는 그 kind', () => {
    expect(requiredAgreementErrorKind(new RequiredAgreementError('MISMATCH'))).toBe('MISMATCH');
  });

  it('그 밖의 오류는 조회 기준으로 분류한다', () => {
    expect(requiredAgreementErrorKind({ code: 'PGRST303' })).toBe('SESSION');
    expect(requiredAgreementErrorKind({ code: '42501' })).toBe('FORBIDDEN');
    expect(requiredAgreementErrorKind(new AgreementContractError('X'))).toBe('CONTRACT');
    expect(requiredAgreementErrorKind(new Error('boom'))).toBe('UNAVAILABLE');
    expect(requiredAgreementErrorKind(undefined)).toBe('UNAVAILABLE');
  });
});
