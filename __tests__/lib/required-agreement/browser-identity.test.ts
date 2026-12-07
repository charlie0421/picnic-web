/**
 * PICNIC-3353 동의 화면의 브라우저 신원 읽기와 RPC 전송.
 *
 * 신원은 저장된 세션에서만 읽는다. key 는 `사용자:session_id` 라 같은 사용자의 새 로그인도
 * 다른 신원이다. 전송은 화면이 확인한 토큰을 Authorization 에 고정한다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getSession = vi.fn();
const signOut = vi.fn();
const rpc = vi.fn();

vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({ auth: { getSession, signOut }, rpc }),
}));

import { clearSessionIfCurrent, identityFromSession, readBrowserIdentity } from '@/lib/required-agreement/browser-identity';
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

  describe('세션 읽기 기한(10초)', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('getSession 이 끝나지 않으면 10초에 BROWSER_SESSION_UNAVAILABLE 로 실패하고 9.999초에는 기다린다', async () => {
      getSession.mockReturnValue(new Promise(() => {}));
      let outcome: 'pending' | 'resolved' | Error = 'pending';
      readBrowserIdentity().then(
        () => {
          outcome = 'resolved';
        },
        (error: Error) => {
          outcome = error;
        },
      );

      await vi.advanceTimersByTimeAsync(9_999);
      expect(outcome).toBe('pending');

      await vi.advanceTimersByTimeAsync(1);
      expect(outcome).toBeInstanceOf(Error);
      expect((outcome as unknown as Error).message).toBe('BROWSER_SESSION_UNAVAILABLE');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('기한 안에 끝나면 타이머를 남기지 않는다', async () => {
      getSession.mockResolvedValue({ data: { session: session() }, error: null });
      await expect(readBrowserIdentity()).resolves.toMatchObject({ key: `${USER_1}:s1` });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('기한 안에 예외로 끝나도 타이머를 남기지 않는다', async () => {
      getSession.mockRejectedValue(new Error('boom'));
      await expect(readBrowserIdentity()).rejects.toThrow('boom');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('기한이 지난 뒤 도착한 결과는 버린다', async () => {
      let settle!: (value: unknown) => void;
      getSession.mockReturnValue(new Promise((resolve) => (settle = resolve)));
      const read = readBrowserIdentity();
      const expectation = expect(read).rejects.toThrow('BROWSER_SESSION_UNAVAILABLE');
      await vi.advanceTimersByTimeAsync(10_000);
      settle({ data: { session: session() }, error: null });
      await expectation;
    });
  });
});

describe('clearSessionIfCurrent', () => {
  const SESSION_COOKIE = 'sb-testproject-auth-token';
  const VERIFIER_COOKIE = `${SESSION_COOKIE}-code-verifier`;

  /** SDK 가 쿠키에 쓰는 것과 같은 표기(base64-<base64url JSON>). */
  function cookieValue(userId: string, sessionId: string) {
    const json = JSON.stringify({
      access_token: jwt({ sub: userId, session_id: sessionId }),
      expires_at: 1_900_000_000,
      refresh_token: `refresh-${userId}-${sessionId}`,
      user: { id: userId },
    });
    return `base64-${Buffer.from(json).toString('base64url')}`;
  }

  function setCookie(name: string, value: string) {
    document.cookie = `${name}=${encodeURIComponent(value)}; Path=/`;
  }

  const cookieNames = () =>
    document.cookie
      .split(/; */)
      .filter(Boolean)
      .map((pair) => pair.slice(0, pair.indexOf('=')));

  function clearAllCookies() {
    for (const name of cookieNames()) document.cookie = `${name}=; Path=/; Max-Age=0`;
  }

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://testproject.supabase.co');
    clearAllCookies();
  });

  afterEach(() => {
    clearAllCookies();
    vi.unstubAllEnvs();
  });

  it('저장된 세션이 같은 신원이면 로그인 쿠키(조각 포함)를 지우고 검증값은 둔다', () => {
    const value = cookieValue(USER_1, 's1');
    setCookie(`${SESSION_COOKIE}.0`, value.slice(0, 40));
    setCookie(`${SESSION_COOKIE}.1`, value.slice(40));
    setCookie(VERIFIER_COOKIE, 'verifier-of-other-tab');
    setCookie('picnic_other', 'keep');

    expect(clearSessionIfCurrent(`${USER_1}:s1`)).toBe('cleared');
    expect(cookieNames().sort()).toEqual(['picnic_other', VERIFIER_COOKIE].sort());
  });

  it('다른 사용자의 세션이면 아무 쿠키도 지우지 않는다', () => {
    setCookie(SESSION_COOKIE, cookieValue(USER_2, 's9'));
    expect(clearSessionIfCurrent(`${USER_1}:s1`)).toBe('other');
    expect(cookieNames()).toEqual([SESSION_COOKIE]);
  });

  it('같은 사용자라도 session_id 가 다르면 아무 쿠키도 지우지 않는다', () => {
    setCookie(SESSION_COOKIE, cookieValue(USER_1, 's2'));
    expect(clearSessionIfCurrent(`${USER_1}:s1`)).toBe('other');
    expect(cookieNames()).toEqual([SESSION_COOKIE]);
  });

  it('로그인 쿠키가 없으면 empty', () => {
    setCookie(VERIFIER_COOKIE, 'v');
    expect(clearSessionIfCurrent(`${USER_1}:s1`)).toBe('empty');
    expect(cookieNames()).toEqual([VERIFIER_COOKIE]);
  });

  it('읽을 수 없는 세션이면 지우지 않는다', () => {
    setCookie(SESSION_COOKIE, 'garbage');
    expect(clearSessionIfCurrent(`${USER_1}:s1`)).toBe('unreadable');
    expect(cookieNames()).toEqual([SESSION_COOKIE]);
  });

  it('SDK 를 거치지 않는다(대조와 삭제 사이에 기다리지 않는다)', () => {
    setCookie(SESSION_COOKIE, cookieValue(USER_1, 's1'));
    const result = clearSessionIfCurrent(`${USER_1}:s1`);
    expect(result).toBe('cleared');
    expect(getSession).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });

  describe('운영 호스트(https://www.picnic.fan)', () => {
    let originalLocation: Location;
    let writes: string[];

    beforeEach(() => {
      originalLocation = window.location;
      Object.defineProperty(window, 'location', {
        configurable: true,
        writable: true,
        value: { ...originalLocation, hostname: 'www.picnic.fan', protocol: 'https:', origin: 'https://www.picnic.fan' },
      });
      writes = [];
    });

    afterEach(() => {
      // 인스턴스에 덮은 접근자를 지워 jsdom 의 document.cookie 로 되돌린다.
      delete (document as unknown as { cookie?: string }).cookie;
      Object.defineProperty(window, 'location', { configurable: true, writable: true, value: originalLocation });
    });

    /** 읽기는 주어진 쿠키 헤더를 돌려주고, 쓰기는 모두 기록한다(jsdom 은 http 라 Secure 쿠키를 다루지 못한다). */
    function stubCookieJar(pairs: Array<[string, string]>) {
      const header = pairs.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('; ');
      Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: () => header,
        set: (value: string) => {
          writes.push(value);
        },
      });
    }

    it('조각마다 호스트 전용(Secure)과 .picnic.fan 사본을 한 번씩 만료시키고 검증값은 쓰지 않는다', () => {
      const value = cookieValue(USER_1, 's1');
      const chunks = [`${SESSION_COOKIE}.0`, `${SESSION_COOKIE}.1`];
      stubCookieJar([
        [chunks[0], value.slice(0, 40)],
        [chunks[1], value.slice(40)],
        [VERIFIER_COOKIE, 'verifier-of-other-tab'],
        ['picnic_other', 'keep'],
      ]);

      expect(clearSessionIfCurrent(`${USER_1}:s1`)).toBe('cleared');

      for (const name of chunks) {
        const mine = writes.filter((write) => write.startsWith(`${name}=`));
        expect(mine).toHaveLength(2);
        expect(mine).toContain(`${name}=; Path=/; Max-Age=0; Secure; SameSite=Lax`);
        expect(mine).toContain(`${name}=; Path=/; Domain=.picnic.fan; Max-Age=0; SameSite=Lax`);
      }
      expect(writes.filter((write) => write.startsWith(`${VERIFIER_COOKIE}=`))).toEqual([]);
      expect(writes).toHaveLength(4);
    });
  });
});

describe('browserAgreementTransport', () => {
  it('화면이 확인한 토큰을 Authorization 에 고정한다', async () => {
    const result = { data: { ok: true }, error: null };
    const setHeader = vi.fn(() => Promise.resolve(result));
    const abortSignal = vi.fn(() => ({ setHeader }));
    rpc.mockReturnValue({ abortSignal });
    await expect(browserAgreementTransport.rpc('get_required_agreement_status', {}, 'tok-1')).resolves.toBe(result);
    expect(rpc).toHaveBeenCalledWith('get_required_agreement_status', {});
    expect(setHeader).toHaveBeenCalledWith('Authorization', 'Bearer tok-1');
    expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });
});
