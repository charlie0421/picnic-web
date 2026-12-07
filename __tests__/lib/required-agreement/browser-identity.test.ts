/**
 * PICNIC-3353 동의 화면의 브라우저 신원 읽기와 RPC 전송.
 *
 * 신원은 저장된 세션에서만 읽는다. key 는 `사용자:session_id` 라 같은 사용자의 새 로그인도
 * 다른 신원이다. 전송은 화면이 확인한 토큰을 Authorization 에 고정한다.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getSession = vi.fn();
const signOut = vi.fn();
const rpc = vi.fn();

vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({ auth: { getSession, signOut }, rpc }),
}));

import { identityFromSession, readBrowserIdentity, signOutLocalIfCurrent } from '@/lib/required-agreement/browser-identity';
import { browserAgreementTransport } from '@/lib/required-agreement/browser-transport';

const USER_1 = '11111111-1111-4111-8111-111111111111';
const USER_2 = '22222222-2222-4222-8222-222222222222';

function jwt(claims: Record<string, unknown>) {
  const enc = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${enc({ alg: 'HS256' })}.${enc(claims)}.sig`;
}

function session(userId = USER_1, sessionId: string | null = 's1', email: string | null = 'fan@example.com') {
  const claims: Record<string, unknown> = { sub: userId };
  if (sessionId) claims.session_id = sessionId;
  return { access_token: jwt(claims), user: { id: userId, email } };
}

beforeEach(() => {
  getSession.mockReset();
  signOut.mockReset();
  rpc.mockReset();
});

describe('identityFromSession', () => {
  it('key 는 사용자와 session_id 로 만든다', () => {
    const value = session();
    expect(identityFromSession(value)).toEqual({
      key: `${USER_1}:s1`,
      userId: USER_1,
      accessToken: value.access_token,
      sessionId: 's1',
      email: 'fan@example.com',
    });
  });

  it('session_id 가 없으면 토큰마다 다른 신원이다', () => {
    const value = session(USER_1, null);
    expect(identityFromSession(value)).toMatchObject({
      key: `${USER_1}:token:${value.access_token}`,
      sessionId: null,
    });
  });

  it('세션 사용자와 토큰 sub 가 다르면 신원이 없다', () => {
    const value = { ...session(USER_1), user: { id: USER_2, email: null } };
    expect(identityFromSession(value)).toBeNull();
  });

  it.each([null, undefined, 'x', {}, { access_token: '' }, { access_token: 'not-a-jwt' }])(
    '형식이 맞지 않으면 null (%#)',
    (value) => {
      expect(identityFromSession(value)).toBeNull();
    },
  );

  it('이메일이 문자열이 아니면 null 로 둔다', () => {
    expect(identityFromSession(session(USER_1, 's1', null))?.email).toBeNull();
  });
});

describe('readBrowserIdentity', () => {
  it('저장된 세션의 신원을 돌려준다', async () => {
    getSession.mockResolvedValue({ data: { session: session() }, error: null });
    await expect(readBrowserIdentity()).resolves.toMatchObject({ key: `${USER_1}:s1`, userId: USER_1 });
  });

  it('세션이 없으면 null', async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: null });
    await expect(readBrowserIdentity()).resolves.toBeNull();
  });

  it('세션 없이 오류만 오면 로그아웃으로 단정하지 않고 던진다', async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: { name: 'AuthRetryableFetchError' } });
    await expect(readBrowserIdentity()).rejects.toThrow('BROWSER_SESSION_UNAVAILABLE');
  });

  it('세션 읽기가 예외를 던지면 그대로 실패한다', async () => {
    getSession.mockRejectedValue(new Error('boom'));
    await expect(readBrowserIdentity()).rejects.toThrow();
  });
});

describe('signOutLocalIfCurrent', () => {
  it('저장된 세션이 같은 key 일 때만 이 브라우저에서 로그아웃한다', async () => {
    getSession.mockResolvedValue({ data: { session: session() }, error: null });
    signOut.mockResolvedValue({ error: null });
    await expect(signOutLocalIfCurrent(`${USER_1}:s1`)).resolves.toBe(true);
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('다른 세션이면 로그아웃하지 않는다', async () => {
    getSession.mockResolvedValue({ data: { session: session(USER_2, 's9') }, error: null });
    await expect(signOutLocalIfCurrent(`${USER_1}:s1`)).resolves.toBe(false);
    expect(signOut).not.toHaveBeenCalled();
  });

  it('세션 읽기나 로그아웃이 실패해도 던지지 않는다', async () => {
    getSession.mockRejectedValue(new Error('boom'));
    await expect(signOutLocalIfCurrent(`${USER_1}:s1`)).resolves.toBe(false);
  });
});

describe('browserAgreementTransport', () => {
  it('화면이 확인한 토큰을 Authorization 에 고정한다', async () => {
    const result = { data: { ok: true }, error: null };
    const setHeader = vi.fn(() => Promise.resolve(result));
    rpc.mockReturnValue({ setHeader });
    await expect(browserAgreementTransport.rpc('get_required_agreement_status', {}, 'tok-1')).resolves.toBe(result);
    expect(rpc).toHaveBeenCalledWith('get_required_agreement_status', {});
    expect(setHeader).toHaveBeenCalledWith('Authorization', 'Bearer tok-1');
  });
});
