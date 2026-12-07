// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * PICNIC-3353 웹 본인 탈퇴 (POST /api/account/self-delete, D9·D10).
 *
 * 동의 전에도 열린 본인 권리 경로다. 기존 delete-user Edge Function 을 요청한 사용자 본인의
 * 세션 토큰으로 부르고 본문은 { userId } 다. service_role 은 쓰지 않는다.
 * 토큰은 요청 쿠키에서 직접 읽고 갱신하지 않는다. 늦게 도착한 응답이 그사이 로그인한 새 계정의
 * 쿠키를 지우거나 덮어쓰지 않도록 어떤 응답도 Set-Cookie 를 싣지 않는다.
 * 거절된 모든 경우에 delete-user 호출은 0번이다.
 */

const h = vi.hoisted(() => ({
  createClient: vi.fn(),
  getUser: vi.fn(),
  invoke: vi.fn(),
  rpc: vi.fn(),
  serverClient: vi.fn(),
}));

vi.mock('@supabase/supabase-js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@supabase/supabase-js')>();
  return { ...actual, createClient: h.createClient };
});
// 쓰기 가능한 쿠키 저장소(next/headers)의 세션 클라이언트를 쓰지 않는다.
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: h.serverClient,
  getServerUser: h.serverClient,
}));

import { POST } from '@/app/api/account/self-delete/route';
import { SELF_DELETE_CONFIRMATION } from '@/lib/required-agreement/contract';

const ORIGIN = 'https://www.picnic.fan';
const SUPABASE_URL = 'https://fixture.supabase.co';
const COOKIE_NAME = 'sb-fixture-auth-token';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = 'sess-1';
const EMAIL = 'member@example.invalid';
const REVIEW_EMAIL = 'review@example.invalid';

const b64url = (value: string) => Buffer.from(value).toString('base64url');

function jwt(claims: Record<string, unknown>) {
  return `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}.sig`;
}
const TOKEN = jwt({ sub: USER_ID, session_id: SESSION_ID, email: EMAIL, exp: 4102444800 });

/** @supabase/ssr 가 쓰는 쿠키 값(base64-JSON 세션). */
function sessionCookieValue(accessToken: string, sub = USER_ID) {
  const session = {
    access_token: accessToken,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: 4102444800,
    refresh_token: 'refresh-fixture',
    user: { id: sub, email: EMAIL, identities: [] },
  };
  return `base64-${b64url(JSON.stringify(session))}`;
}

function cookieHeader(accessToken = TOKEN, sub = USER_ID) {
  return `${COOKIE_NAME}=${sessionCookieValue(accessToken, sub)}; other=1`;
}

const validBody = () => ({ userId: USER_ID, sessionId: SESSION_ID, confirmation: SELF_DELETE_CONFIRMATION });

function request(
  body: unknown = validBody(),
  headers: Record<string, string | null> = {},
): NextRequest {
  const base: Record<string, string | null> = {
    origin: ORIGIN,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/json',
    cookie: cookieHeader(),
    ...headers,
  };
  const sent: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) if (value !== null) sent[name] = value;
  return new NextRequest(`${ORIGIN}/api/account/self-delete`, {
    method: 'POST',
    headers: sent,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function expectRejected(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  const body = await res.json();
  expect(body).toMatchObject({ success: false, code });
  expect(typeof body.error).toBe('string');
  expect(res.headers.get('cache-control')).toContain('no-store');
  expect(res.headers.getSetCookie()).toEqual([]);
  expect(h.invoke).not.toHaveBeenCalled();
  return body;
}

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-fixture');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-fixture');
  vi.stubEnv('PORTONE_REVIEWER_USER_ID', '');
  vi.stubEnv('PORTONE_REVIEW_TEST_CHANNEL_KEY', '');
  vi.stubEnv('PORTONE_REVIEW_LOGIN_EMAIL', '');
  h.getUser.mockResolvedValue({ data: { user: { id: USER_ID, email: EMAIL, is_anonymous: false } }, error: null });
  h.invoke.mockResolvedValue({ data: { message: 'User deleted successfully' }, error: null });
  h.rpc.mockRejectedValue(new Error('rpc must not be called'));
  h.createClient.mockImplementation(() => ({
    auth: { getUser: h.getUser },
    functions: { invoke: h.invoke },
    rpc: h.rpc,
  }));
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  // 로그에 토큰·이메일이 남지 않는다.
  for (const call of consoleError.mock.calls) {
    const text = call.map((part) => String(part)).join(' ');
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain(REVIEW_EMAIL);
  }
  consoleError.mockRestore();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('성공', () => {
  it('요청 쿠키의 토큰을 검증하고, 같은 토큰으로 delete-user 를 한 번 부른다', async () => {
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.getSetCookie()).toEqual([]);

    expect(h.getUser).toHaveBeenCalledWith(TOKEN);
    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(h.invoke).toHaveBeenCalledWith('delete-user', {
      body: { userId: USER_ID },
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
  });

  it('세션을 저장하지 않는 anon 키 클라이언트만 만든다(service_role·쿠키 저장소 없음, 동의 상태 조회 없음)', async () => {
    await POST(request());
    expect(h.createClient).toHaveBeenCalled();
    for (const [url, key, options] of h.createClient.mock.calls) {
      expect(url).toBe(SUPABASE_URL);
      expect(key).toBe('anon-fixture');
      expect(options?.auth).toMatchObject({ persistSession: false, autoRefreshToken: false });
    }
    expect(h.serverClient).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('조각으로 나뉜 세션 쿠키에서도 토큰을 읽는다', async () => {
    const value = sessionCookieValue(TOKEN);
    const cut = Math.floor(value.length / 2);
    const res = await POST(request(validBody(), {
      cookie: `${COOKIE_NAME}.0=${value.slice(0, cut)}; ${COOKIE_NAME}.1=${value.slice(cut)}`,
    }));
    expect(res.status).toBe(200);
    expect(h.invoke).toHaveBeenCalledWith('delete-user', expect.objectContaining({
      headers: { Authorization: `Bearer ${TOKEN}` },
    }));
  });

  it('Sec-Fetch-Site 를 보내지 않는 브라우저도 같은 출처 Origin 이면 받는다', async () => {
    const res = await POST(request(validBody(), { 'sec-fetch-site': null }));
    expect(res.status).toBe(200);
  });

  it('JSON content-type 에 charset 이 붙어도 받는다', async () => {
    const res = await POST(request(validBody(), { 'content-type': 'application/json; charset=utf-8' }));
    expect(res.status).toBe(200);
  });
});

describe('출처·형식 거절', () => {
  it.each([
    ['다른 출처', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }],
    ['Origin 없음', { origin: null }],
    ['Origin 이 null 문자열', { origin: 'null' }],
    ['같은 사이트지만 다른 출처', { origin: ORIGIN, 'sec-fetch-site': 'same-site' }],
    ['Origin 은 같지만 Sec-Fetch-Site 가 cross-site', { origin: ORIGIN, 'sec-fetch-site': 'cross-site' }],
    ['Sec-Fetch-Site 가 none', { origin: ORIGIN, 'sec-fetch-site': 'none' }],
  ])('%s → 403 CROSS_ORIGIN_REJECTED, 인증 전에 끝난다', async (_label, headers) => {
    await expectRejected(await POST(request(validBody(), headers)), 403, 'CROSS_ORIGIN_REJECTED');
    expect(h.getUser).not.toHaveBeenCalled();
  });

  // F18 규칙: Origin 정확 일치가 통제다. Sec-Fetch-Site 가 없으면 받고, 있으면 same-origin 만 받는다.
  it('규칙 1: 같은 출처 Origin 이고 Sec-Fetch-Site 가 없으면 받는다(오래된 브라우저)', async () => {
    const res = await POST(request(validBody(), { origin: ORIGIN, 'sec-fetch-site': null }));
    expect(res.status).toBe(200);
    expect(h.invoke).toHaveBeenCalledTimes(1);
  });

  it.each(['same-site', 'cross-site', 'none', 'SAME-ORIGIN', ''])(
    '규칙 2: Sec-Fetch-Site 가 있고 same-origin 이 아니면(%p) Origin 이 같아도 403 CROSS_ORIGIN_REJECTED',
    async (fetchSite) => {
      await expectRejected(
        await POST(request(validBody(), { origin: ORIGIN, 'sec-fetch-site': fetchSite })),
        403,
        'CROSS_ORIGIN_REJECTED',
      );
      expect(h.getUser).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['text/plain', { 'content-type': 'text/plain' }],
    ['form', { 'content-type': 'application/x-www-form-urlencoded' }],
    ['content-type 없음', { 'content-type': null }],
  ])('%s → 415 UNSUPPORTED_MEDIA_TYPE', async (_label, headers) => {
    await expectRejected(await POST(request(validBody(), headers)), 415, 'UNSUPPORTED_MEDIA_TYPE');
    expect(h.getUser).not.toHaveBeenCalled();
  });
});

describe('인증', () => {
  it('세션 쿠키가 없으면 401 이고 인증 서버를 부르지 않는다', async () => {
    await expectRejected(await POST(request(validBody(), { cookie: 'other=1' })), 401, 'UNAUTHORIZED');
    expect(h.getUser).not.toHaveBeenCalled();
  });

  it('읽을 수 없는 세션 쿠키는 401 이다', async () => {
    await expectRejected(await POST(request(validBody(), { cookie: `${COOKIE_NAME}=garbage` })), 401, 'UNAUTHORIZED');
    expect(h.getUser).not.toHaveBeenCalled();
  });

  it('다른 프로젝트 이름의 세션 쿠키는 읽지 않는다', async () => {
    const res = await POST(request(validBody(), { cookie: `sb-another-auth-token=${sessionCookieValue(TOKEN)}` }));
    await expectRejected(res, 401, 'UNAUTHORIZED');
  });

  it.each([
    ['만료·거절된 토큰', { data: { user: null }, error: { name: 'AuthApiError', status: 403, code: 'bad_jwt', message: 'x' } }],
    ['401', { data: { user: null }, error: { name: 'AuthApiError', status: 401, message: 'x' } }],
    ['사용자 없음', { data: { user: null }, error: null }],
    ['익명 사용자', { data: { user: { id: USER_ID, is_anonymous: true } }, error: null }],
    ['토큰의 sub 와 다른 사용자', { data: { user: { id: OTHER_ID, email: EMAIL, is_anonymous: false } }, error: null }],
  ])('%s → 401 UNAUTHORIZED', async (_label, reply) => {
    h.getUser.mockResolvedValue(reply);
    await expectRejected(await POST(request()), 401, 'UNAUTHORIZED');
  });

  it.each([
    ['전송 실패', { name: 'AuthRetryableFetchError', status: 0, message: 'fetch failed' }],
    ['503', { name: 'AuthRetryableFetchError', status: 503, message: 'x' }],
    ['500', { name: 'AuthUnknownError', status: 500, message: 'x' }],
    ['429', { name: 'AuthApiError', status: 429, message: 'x' }],
  ])('인증 서버 일시 장애(%s) → 503 AUTH_UNAVAILABLE', async (_label, error) => {
    h.getUser.mockResolvedValue({ data: { user: null }, error });
    const body = await expectRejected(await POST(request()), 503, 'AUTH_UNAVAILABLE');
    expect(body.retryable).toBe(true);
  });

  it('인증 확인이 예외를 던지면 503 AUTH_UNAVAILABLE 이고 Retry-After: 5 다', async () => {
    h.getUser.mockRejectedValue(new TypeError('network'));
    const res = await POST(request());
    await expectRejected(res, 503, 'AUTH_UNAVAILABLE');
    expect(res.headers.get('retry-after')).toBe('5');
  });
});

describe('본문', () => {
  it.each([
    ['JSON 아님', 'not json'],
    ['배열', [USER_ID]],
    ['null', 'null'],
    ['알 수 없는 키', { ...validBody(), targetUserId: OTHER_ID }],
    ['sessionId 누락', { userId: USER_ID, confirmation: SELF_DELETE_CONFIRMATION }],
    ['confirmation 누락', { userId: USER_ID, sessionId: SESSION_ID }],
    ['sessionId 가 문자열 아님', { ...validBody(), sessionId: 1 }],
    ['sessionId 가 빈 문자열', { ...validBody(), sessionId: '' }],
    ['userId 가 문자열 아님', { ...validBody(), userId: 7 }],
    ['confirmation 이 문자열 아님', { ...validBody(), confirmation: true }],
  ])('%s → 400 INVALID_REQUEST', async (_label, body) => {
    await expectRejected(await POST(request(body)), 400, 'INVALID_REQUEST');
  });

  it('다른 사용자의 id → 403 SELF_ONLY', async () => {
    await expectRejected(await POST(request({ ...validBody(), userId: OTHER_ID })), 403, 'SELF_ONLY');
  });

  it('화면이 확인한 세션과 토큰의 session_id 가 다르면 409 SESSION_CHANGED', async () => {
    await expectRejected(await POST(request({ ...validBody(), sessionId: 'sess-old' })), 409, 'SESSION_CHANGED');
  });

  it('토큰에 session_id 가 없으면 409 SESSION_CHANGED', async () => {
    const token = jwt({ sub: USER_ID, email: EMAIL });
    const res = await POST(request(validBody(), { cookie: cookieHeader(token) }));
    await expectRejected(res, 409, 'SESSION_CHANGED');
  });

  it('확인 값이 다르면 400 CONFIRMATION_REQUIRED', async () => {
    await expectRejected(await POST(request({ ...validBody(), confirmation: 'delete' })), 400, 'CONFIRMATION_REQUIRED');
  });
});

describe('결제 심사 계정(D10)', () => {
  function enableReviewer(userId = 'review-user-id') {
    vi.stubEnv('PORTONE_REVIEWER_USER_ID', userId);
    vi.stubEnv('PORTONE_REVIEW_TEST_CHANNEL_KEY', 'test-channel');
    vi.stubEnv('PORTONE_REVIEW_LOGIN_EMAIL', REVIEW_EMAIL);
  }

  it('심사 계정 이메일(대소문자 무시)이면 403 SELF_DELETE_NOT_ALLOWED', async () => {
    enableReviewer();
    h.getUser.mockResolvedValue({ data: { user: { id: USER_ID, email: 'Review@Example.Invalid', is_anonymous: false } }, error: null });
    await expectRejected(await POST(request()), 403, 'SELF_DELETE_NOT_ALLOWED');
  });

  it('심사 계정 사용자 id 이면 403 SELF_DELETE_NOT_ALLOWED', async () => {
    enableReviewer(USER_ID);
    await expectRejected(await POST(request()), 403, 'SELF_DELETE_NOT_ALLOWED');
  });

  it('심사 설정이 꺼져 있으면 같은 이메일이어도 막지 않는다', async () => {
    vi.stubEnv('PORTONE_REVIEW_LOGIN_EMAIL', REVIEW_EMAIL);
    h.getUser.mockResolvedValue({ data: { user: { id: USER_ID, email: REVIEW_EMAIL, is_anonymous: false } }, error: null });
    const res = await POST(request());
    expect(res.status).toBe(200);
  });

  it('심사 계정 사용자 id 만 설정되고 이메일이 없어도 403 SELF_DELETE_NOT_ALLOWED', async () => {
    vi.stubEnv('PORTONE_REVIEWER_USER_ID', USER_ID);
    await expectRejected(await POST(request()), 403, 'SELF_DELETE_NOT_ALLOWED');
  });

  it('심사 사용자 id 와 이메일이 모두 없으면 일반 회원은 탈퇴할 수 있다', async () => {
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(h.invoke).toHaveBeenCalledTimes(1);
  });

  it('심사 설정이 켜져 있어도 다른 회원은 탈퇴할 수 있다', async () => {
    enableReviewer();
    const res = await POST(request());
    expect(res.status).toBe(200);
  });
});

describe('delete-user 결과', () => {
  const httpError = (status: number) => ({ name: 'FunctionsHttpError', context: new Response('{}', { status }) });

  it.each([401, 403])('delete-user 가 %i → 403 SELF_DELETE_REJECTED', async (status) => {
    h.invoke.mockResolvedValue({ data: null, error: httpError(status) });
    const res = await POST(request());
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ success: false, code: 'SELF_DELETE_REJECTED' });
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(h.invoke).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['400', () => ({ data: null, error: httpError(400) })],
    ['500', () => ({ data: null, error: httpError(500) })],
    ['전송 실패', () => ({ data: null, error: { name: 'FunctionsFetchError', context: new TypeError('x') } })],
    ['릴레이 오류', () => ({ data: null, error: { name: 'FunctionsRelayError', context: {} } })],
  ])('delete-user 오류(%s) → 502 SELF_DELETE_FAILED', async (_label, reply) => {
    h.invoke.mockResolvedValue(reply());
    const res = await POST(request());
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ success: false, code: 'SELF_DELETE_FAILED' });
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(h.invoke).toHaveBeenCalledTimes(1);
  });

  it('delete-user 호출이 예외를 던지면 502 SELF_DELETE_FAILED 이고 성공으로 보고하지 않는다', async () => {
    h.invoke.mockRejectedValue(new Error('network'));
    const res = await POST(request());
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ success: false, code: 'SELF_DELETE_FAILED' });
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});
