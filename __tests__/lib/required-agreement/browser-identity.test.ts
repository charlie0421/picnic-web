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
/** USER_1 의 앞 8자. 이메일도 이름도 없을 때 대체 이름에 쓴다. */
const ID8 = USER_1.slice(0, 8);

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
      accountLabel: 'fan@example.com',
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

  describe('accountLabel(화면에 보여 줄 계정 이름)', () => {
    /** 이메일과 user_metadata 를 바꾼 세션. */
    function withUser(email: unknown, metadata?: Record<string, unknown>) {
      const value = session(USER_1, 's1', null);
      return { ...value, user: { id: USER_1, email, ...(metadata ? { user_metadata: metadata } : {}) } };
    }
    const labelOf = (value: unknown) => identityFromSession(value)?.accountLabel;

    it('이메일이 있으면 이메일이다(이름이 있어도)', () => {
      expect(labelOf(withUser('fan@example.com', { name: '피크닉 팬' }))).toBe('fan@example.com');
    });

    it('이메일이 없으면 user_metadata.name 이다', () => {
      const value = withUser(null, { name: '피크닉 팬' });
      expect(labelOf(value)).toBe('피크닉 팬');
      // 기존 email 필드는 그대로 null 이다.
      expect(identityFromSession(value)?.email).toBeNull();
    });

    it.each([
      [{ name: 'n', full_name: 'f', nickname: 'k', preferred_username: 'p', user_name: 'u' }, 'n'],
      [{ full_name: 'f', nickname: 'k', preferred_username: 'p', user_name: 'u' }, 'f'],
      [{ nickname: 'k', preferred_username: 'p', user_name: 'u' }, 'k'],
      [{ preferred_username: 'p', user_name: 'u' }, 'p'],
      [{ user_name: 'u' }, 'u'],
    ])('대체 순서는 name, full_name, nickname, preferred_username, user_name (%#)', (metadata, expected) => {
      expect(labelOf(withUser(undefined, metadata))).toBe(expected);
    });

    it('공백뿐인 값은 건너뛰고, 쓰는 값은 앞뒤 공백을 지운다', () => {
      expect(labelOf(withUser('', { name: '   ', full_name: '\t\n', nickname: '  팬  ' }))).toBe('팬');
    });

    it('보이지 않는 문자(U+200B)뿐인 값은 건너뛴다', () => {
      expect(labelOf(withUser(null, { name: '​', full_name: 'Fan' }))).toBe('Fan');
    });

    it('U+2060 과 공백뿐인 값은 건너뛴다', () => {
      expect(labelOf(withUser(null, { name: ' ⁠ ⁠ ', nickname: '팬' }))).toBe('팬');
      expect(labelOf(withUser(null, { name: '⁠ ⁠' }))).toBe(`ID ${ID8}`);
    });

    it('보이는 글자 사이의 결합 문자(ZWJ)는 그대로 둔다', () => {
      const name = '👩‍💻 dev';
      expect(labelOf(withUser(null, { name, full_name: 'Fan' }))).toBe(name);
    });

    it.each([
      ['한글 채움 문자 U+3164', 'ㅤ'],
      ['한글 초성·중성 채움 U+115F U+1160', 'ᅟᅠ'],
      ['반각 한글 채움 U+FFA0', 'ﾠ'],
      ['결합 자소 연결자 U+034F', '͏'],
      ['이형 선택자 U+FE0F', '️'],
      ['점자 빈칸 U+2800', '⠀'],
    ])('빈칸으로 보이는 문자뿐인 값은 건너뛴다: %s', (_title, name) => {
      expect(labelOf(withUser(null, { name, full_name: 'Fan' }))).toBe('Fan');
      expect(labelOf(withUser(null, { name }))).toBe(`ID ${ID8}`);
    });

    it('유니코드 속성 정규식을 만들지 못하는 브라우저에서도 모듈이 열리고 이름을 돌려준다', async () => {
      const Original = RegExp;
      const Stub = function (pattern: string | RegExp, flags?: string) {
        if (typeof pattern === 'string' && pattern.includes('\\p{')) throw new SyntaxError('Invalid regular expression');
        return new Original(pattern, flags);
      } as unknown as RegExpConstructor;
      Stub.prototype = Original.prototype;
      vi.stubGlobal('RegExp', Stub);
      vi.resetModules();
      try {
        const fresh = await import('@/lib/required-agreement/browser-identity');
        const value = withUser(null, { name: '  Fan  ' });
        expect(fresh.identityFromSession(value)?.accountLabel).toBe('Fan');
        // 판정을 못 해도 공백뿐인 값은 trim 으로 건너뛴다.
        expect(fresh.identityFromSession(withUser(null, { name: '   ', nickname: '팬' }))?.accountLabel).toBe('팬');
      } finally {
        vi.unstubAllGlobals();
        vi.resetModules();
      }
    });

    it('문자열이 아닌 값은 건너뛴다', () => {
      expect(labelOf(withUser(42, { name: 7, full_name: { first: 'a' }, nickname: ['k'], user_name: 'u' }))).toBe('u');
    });

    it('긴 값은 80자(코드 포인트)로 자른다', () => {
      expect(labelOf(withUser(null, { name: 'a'.repeat(200) }))).toBe('a'.repeat(80));
      // 서로게이트 쌍을 반으로 가르지 않는다.
      const label = labelOf(withUser(null, { name: '🎉'.repeat(100) }));
      expect(Array.from(label ?? '')).toHaveLength(80);
      expect(label).toBe('🎉'.repeat(80));
    });

    it.each([
      ['user_metadata 없음', withUser(null)],
      ['user_metadata 가 객체가 아님', { ...withUser(null), user: { id: USER_1, email: null, user_metadata: 'name' } }],
      ['쓸 값 없음', withUser(null, { name: ' ', avatar_url: 'https://example.com/a.png' })],
    ])('쓸 수 있는 값이 없고 제공자도 모르면 ID 와 사용자 id 앞 8자다 (%s)', (_label, value) => {
      expect(labelOf(value)).toBe(`ID ${ID8}`);
    });

    it('토큰만으로 만든 신원도 대체 이름을 갖고 key 는 그대로다', () => {
      const value = session();
      const fromToken = identityFromSession({ access_token: value.access_token });
      expect(fromToken?.accountLabel).toBe(`ID ${ID8}`);
      expect(fromToken?.key).toBe(`${USER_1}:s1`);
      expect(fromToken?.key).toBe(identityFromSession(value)?.key);
    });

    describe('이메일도 이름도 없는 계정의 대체 이름(제공자 · 사용자 id 앞 8자)', () => {
      const APPLE_USER = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

      /** 이메일 없는 세션. provider 는 session.user.app_metadata, claimProvider 는 토큰의 app_metadata 에 싣는다. */
      function noEmail(options: {
        provider?: unknown;
        claimProvider?: unknown;
        metadata?: Record<string, unknown>;
        email?: string | null;
      }) {
        const claims: Record<string, unknown> = { sub: APPLE_USER, session_id: 's1' };
        if ('claimProvider' in options) claims.app_metadata = { provider: options.claimProvider };
        return {
          access_token: jwt(claims),
          user: {
            id: APPLE_USER,
            email: options.email ?? null,
            ...('provider' in options ? { app_metadata: { provider: options.provider } } : {}),
            ...(options.metadata ? { user_metadata: options.metadata } : {}),
          },
        };
      }

      it('Apple 제공자면 Apple · id 앞 8자다', () => {
        expect(labelOf(noEmail({ provider: 'apple' }))).toBe('Apple · 1a2b3c4d');
      });

      it('제공자가 토큰 클레임에만 있어도 같다', () => {
        expect(labelOf(noEmail({ claimProvider: 'apple' }))).toBe('Apple · 1a2b3c4d');
      });

      it.each([
        ['google', 'Google'],
        ['kakao', 'Kakao'],
        ['wechat', 'WeChat'],
      ])('정해진 제공자 이름만 쓴다: %s', (provider, name) => {
        expect(labelOf(noEmail({ provider }))).toBe(`${name} · 1a2b3c4d`);
      });

      it.each([
        ['목록에 없는 제공자', { provider: 'github' }],
        ['제공자 없음', {}],
        ['문자열이 아닌 제공자', { provider: 7 }],
        ['Object 원형의 키', { provider: 'constructor' }],
      ])('제공자를 모르면 ID · id 앞 8자이고 원래 문자열을 보이지 않는다: %s', (_title, options) => {
        expect(labelOf(noEmail(options))).toBe('ID 1a2b3c4d');
      });

      it('세션의 제공자가 토큰 클레임보다 우선한다', () => {
        expect(labelOf(noEmail({ provider: 'kakao', claimProvider: 'apple' }))).toBe('Kakao · 1a2b3c4d');
      });

      it('이메일이 있으면 이메일이 이긴다', () => {
        expect(labelOf(noEmail({ provider: 'apple', email: 'fan@example.com', metadata: { name: 'Fan' } }))).toBe(
          'fan@example.com',
        );
      });

      it('보통 이름이 있으면 이름이 이긴다', () => {
        expect(labelOf(noEmail({ provider: 'apple', metadata: { name: 'Fan' } }))).toBe('Fan');
      });

      it('자른 뒤 보이는 글자가 없는 값은 건너뛴다(앞 80자가 U+200B)', () => {
        const name = `${'​'.repeat(80)}Fan`;
        expect(labelOf(noEmail({ provider: 'apple', metadata: { name, full_name: 'Real' } }))).toBe('Real');
        expect(labelOf(noEmail({ provider: 'kakao', metadata: { name } }))).toBe('Kakao · 1a2b3c4d');
      });
    });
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
