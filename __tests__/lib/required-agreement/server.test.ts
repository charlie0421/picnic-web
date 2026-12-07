// @vitest-environment node
/**
 * PICNIC-3353 필수 약관 동의 서버 판정.
 *
 * 상태는 요청 사용자의 세션 클라이언트로만 읽는다(service_role 금지).
 * 판정 실패는 통과시키지 않는다(fail-closed). 응답은 { success: false, error, code } 와
 * Cache-Control: no-store 이고, 503 은 Retry-After: 5 와 retryable: true 를 싣는다.
 */
import { readFileSync } from 'fs';
import path from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agreementGateResponse,
  readAgreementGate,
  requireAgreementForUser,
  type AgreementGate,
} from '@/lib/required-agreement/server';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const T1 = '2026-12-01T09:00:00.000Z';

type Reply = { data: unknown; error: unknown };

function client(reply: Reply | Error) {
  const rpc = vi.fn(async (..._args: unknown[]): Promise<Reply> => {
    if (reply instanceof Error) throw reply;
    return reply;
  });
  return { rpc };
}

const ok = (overrides: Record<string, unknown> = {}): Reply => ({
  data: { user_id: USER_ID, agreed: true, terms: T1, privacy: T1, ...overrides },
  error: null,
});
const fail = (code: string): Reply => ({
  data: null,
  error: { code, message: `raw database message for ${code} user@example.com`, details: 'secret' },
});

// 실제 Supabase 클라이언트가 RpcCapable 에 들어맞는지 컴파일 단계에서 확인한다(호출하지 않는다).
export const typeCheckRealClient = (supabase: SupabaseClient<any, any, any>) =>
  Promise.all([readAgreementGate(supabase, USER_ID), requireAgreementForUser(supabase, USER_ID)]);

let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readAgreementGate', () => {
  it('상태 RPC 를 인자 없이 한 번 부른다', async () => {
    const c = client(ok());
    await expect(readAgreementGate(c, USER_ID)).resolves.toBe('agreed');
    expect(c.rpc).toHaveBeenCalledTimes(1);
    expect(c.rpc.mock.calls[0]).toEqual(['get_required_agreement_status']);
  });

  it.each(['PGRST301', 'PGRST302', 'PGRST303', '28000'])('%s → session-expired', async (code) => {
    await expect(readAgreementGate(client(fail(code)), USER_ID)).resolves.toBe('session-expired');
  });

  it('42501 → forbidden', async () => {
    await expect(readAgreementGate(client(fail('42501')), USER_ID)).resolves.toBe('forbidden');
  });

  it.each(['PGRST202', '40001', '57014', 'XX000', ''])('오류 코드 %p → unavailable', async (code) => {
    await expect(readAgreementGate(client(fail(code)), USER_ID)).resolves.toBe('unavailable');
  });

  it('code 가 없는 오류 → unavailable', async () => {
    await expect(readAgreementGate(client({ data: null, error: { message: 'x' } }), USER_ID)).resolves.toBe(
      'unavailable',
    );
  });

  it('예외 → unavailable', async () => {
    await expect(readAgreementGate(client(new TypeError('fetch failed')), USER_ID)).resolves.toBe('unavailable');
  });

  it.each([
    ['null', { data: null, error: null }],
    ['배열', { data: [ok().data], error: null }],
    ['agreed 문자열', ok({ agreed: 'true' })],
    ['ISO 아님', ok({ terms: 'yesterday' })],
  ])('형식 오류(%s) → unavailable', async (_label, reply) => {
    await expect(readAgreementGate(client(reply), USER_ID)).resolves.toBe('unavailable');
  });

  it('다른 user_id → unavailable (완료 상태여도 통과시키지 않는다)', async () => {
    await expect(readAgreementGate(client(ok({ user_id: OTHER_ID })), USER_ID)).resolves.toBe('unavailable');
  });

  it.each([
    ['terms 만 있음', ok({ privacy: null })],
    ['privacy 만 있음', ok({ terms: null })],
    ['agreed false', ok({ agreed: false })],
    ['아무 동의 없음', ok({ agreed: false, terms: null, privacy: null })],
  ])('%s → required', async (_label, reply) => {
    await expect(readAgreementGate(client(reply), USER_ID)).resolves.toBe('required');
  });

  it('완료 상태 → agreed', async () => {
    await expect(readAgreementGate(client(ok()), USER_ID)).resolves.toBe('agreed');
  });

  it('로그에 DB 원문 오류·이메일을 남기지 않고 코드만 남긴다', async () => {
    await readAgreementGate(client(fail('57014')), USER_ID);
    await readAgreementGate(client(new Error('connect to user@example.com failed')), USER_ID);
    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).toContain('57014');
    expect(logged).not.toContain('raw database message');
    expect(logged).not.toContain('user@example.com');
    expect(logged).not.toContain('secret');
  });
});

describe('agreementGateResponse', () => {
  it('agreed → null', () => {
    expect(agreementGateResponse('agreed')).toBeNull();
  });

  it.each([
    ['required', 403, 'REQUIRED_AGREEMENT'],
    ['forbidden', 403, 'ACCOUNT_INACTIVE'],
    ['session-expired', 401, 'UNAUTHORIZED'],
    ['unavailable', 503, 'REQUIRED_AGREEMENT_UNAVAILABLE'],
  ] as const)('%s → %i %s', async (gate, status, code) => {
    const response = agreementGateResponse(gate as AgreementGate);
    expect(response).not.toBeNull();
    expect(response!.status).toBe(status);
    expect(response!.headers.get('cache-control')).toBe('no-store');
    expect(response!.headers.get('location')).toBeNull();
    const body = await response!.json();
    expect(body.success).toBe(false);
    expect(body.code).toBe(code);
    expect(typeof body.error).toBe('string');
    expect(body.error.length).toBeGreaterThan(0);
  });

  it('503 은 Retry-After: 5 와 retryable: true 를 싣는다', async () => {
    const response = agreementGateResponse('unavailable')!;
    expect(response.headers.get('retry-after')).toBe('5');
    expect((await response.json()).retryable).toBe(true);
  });

  it('503 이 아니면 Retry-After 와 retryable 이 없다', async () => {
    for (const gate of ['required', 'forbidden', 'session-expired'] as const) {
      const response = agreementGateResponse(gate)!;
      expect(response.headers.get('retry-after')).toBeNull();
      expect((await response.json()).retryable).toBeUndefined();
    }
  });
});

describe('requireAgreementForUser', () => {
  it('동의 완료면 null', async () => {
    await expect(requireAgreementForUser(client(ok()), USER_ID)).resolves.toBeNull();
  });

  it('미동의면 403 REQUIRED_AGREEMENT', async () => {
    const response = await requireAgreementForUser(client(ok({ privacy: null })), USER_ID);
    expect(response?.status).toBe(403);
    expect((await response!.json()).code).toBe('REQUIRED_AGREEMENT');
  });

  it('조회 실패면 503', async () => {
    const response = await requireAgreementForUser(client(fail('40001')), USER_ID);
    expect(response?.status).toBe(503);
    expect(response?.headers.get('retry-after')).toBe('5');
  });

  it('비활성 계정이면 403 ACCOUNT_INACTIVE', async () => {
    const response = await requireAgreementForUser(client(fail('42501')), USER_ID);
    expect(response?.status).toBe(403);
    expect((await response!.json()).code).toBe('ACCOUNT_INACTIVE');
  });

  it('JWT 거절이면 401 UNAUTHORIZED', async () => {
    const response = await requireAgreementForUser(client(fail('PGRST303')), USER_ID);
    expect(response?.status).toBe(401);
    expect((await response!.json()).code).toBe('UNAUTHORIZED');
  });
});

describe('조회 시간 제한', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // 답하지 않는 상태 RPC.
  const hanging = () => ({ rpc: vi.fn(() => new Promise<Reply>(() => {})) });
  const settledFlag = (promise: Promise<unknown>) => {
    const state = { settled: false, value: undefined as unknown };
    promise.then((value) => { state.settled = true; state.value = value; });
    return state;
  };

  it('RPC 가 답하지 않으면 5000 ms 에 unavailable', async () => {
    const state = settledFlag(readAgreementGate(hanging(), USER_ID));
    await vi.advanceTimersByTimeAsync(4999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.value).toBe('unavailable');
  });

  it('timeoutMs 로 시간 제한을 바꿀 수 있다', async () => {
    const state = settledFlag(readAgreementGate(hanging(), USER_ID, { timeoutMs: 2000 }));
    await vi.advanceTimersByTimeAsync(1999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.value).toBe('unavailable');
  });

  it('requireAgreementForUser 는 5000 ms 에 Retry-After 가 있는 503 을 돌려준다', async () => {
    const pending = requireAgreementForUser(hanging(), USER_ID);
    const state = settledFlag(pending);
    await vi.advanceTimersByTimeAsync(4999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const response = await pending;
    expect(response?.status).toBe(503);
    expect(response?.headers.get('retry-after')).toBe('5');
    expect((await response!.json()).code).toBe('REQUIRED_AGREEMENT_UNAVAILABLE');
  });

  it('제때 답한 조회는 타이머를 남기지 않는다', async () => {
    await expect(readAgreementGate(client(ok()), USER_ID)).resolves.toBe('agreed');
    await expect(readAgreementGate(client(new TypeError('fetch failed')), USER_ID)).resolves.toBe('unavailable');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('모듈 경계', () => {
  it('server.ts 는 next/headers 와 service_role 을 쓰지 않는다 (미들웨어가 임포트한다)', () => {
    const source = readFileSync(path.join(process.cwd(), 'lib/required-agreement/server.ts'), 'utf8');
    expect(source).not.toMatch(/from\s+['"]next\/headers['"]/);
    expect(source).not.toMatch(/from\s+['"]@\/lib\/supabase\/server['"]/);
    expect(source).not.toMatch(/SERVICE_ROLE_KEY|createServiceRoleClient|@\/lib\/supabase\/admin/);
  });
});
