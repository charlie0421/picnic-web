// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.picnic.fan/ko/vote"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserClient } from '@supabase/ssr';
import { createBrowserSessionCookies } from '@/lib/supabase/browser-session-cookies';
import { accessTokenOf, parseCookiePairs, resolveSessionCookies } from '@/lib/supabase/session-cookies';
import { AuthServer, cookiePairs, encoded, nowSeconds, session, STORAGE_KEY, SUPABASE_URL, VERIFIER_KEY, type FixtureSession } from '../../helpers/auth-session-fixture';

const SLOT = `${STORAGE_KEY}-flow-abcdefgh12-code-verifier`;
const set = (name: string, value: string, scope: 'host' | 'shared') => {
  document.cookie = `${name}=${value}; Path=/; Max-Age=100000${scope === 'shared' ? '; Domain=.picnic.fan' : ''}`;
};
const put = (value: FixtureSession, scope: 'host' | 'shared') => cookiePairs(value).forEach(([name, text]) => set(name, text, scope));
const stored = (name: string) => document.cookie.split('; ').filter((pair) => pair.startsWith(`${name}=`));
const names = () => document.cookie.split('; ').filter(Boolean).map((pair) => pair.split('=')[0]).filter((name) => name.includes('auth-token')).sort();
/** `.picnic.fan` 사본을 지운 뒤 남는 것이 호스트 전용 사본이다. */
const hostOnlyAfterDroppingShared = () => {
  for (const name of new Set(names())) document.cookie = `${name}=; Path=/; Domain=.picnic.fan; Max-Age=0`;
  return names();
};
const clear = () => {
  for (const name of new Set(document.cookie.split('; ').map((pair) => pair.split('=')[0]))) {
    document.cookie = `${name}=; Path=/; Max-Age=0`;
    document.cookie = `${name}=; Path=/; Domain=.picnic.fan; Max-Age=0`;
  }
};
/** 쓰기를 하나씩 엿보는 document */
const spy = (onWrite: (line: string) => void) => ({ get cookie() { return document.cookie; }, set cookie(line: string) { document.cookie = line; onWrite(line); } }) as Document;

/** 뒷조각이 닫는 괄호뿐인 세션의 조각 둘. 글자 안에서 끝나는 첫 조각 뒤에는 이어지지 않는다. */
const closing = (name: string, expiry: number): [string, string][] => {
  for (let padding = 1500; padding < 2400; padding += 1) {
    const value = session(name, expiry, { padding });
    const { padding: text, ...user } = value.user;
    const pairs = cookiePairs({ ...value, user: { ...user, padding: text, last: {} } });
    if (pairs.length === 2 && pairs[1][1].length < 6) return pairs;
  }
  throw new Error('no such padding');
};
const joins = (...parts: string[]) => { try { JSON.parse(Buffer.from(parts.join('').slice(7), 'base64url').toString('utf8')); return true; } catch { return false; } };
const refreshTokenNow = () => {
  const values = resolveSessionCookies(parseCookiePairs(document.cookie)).values;
  let text = values.get(STORAGE_KEY) ?? '';
  for (let i = 0; values.has(`${STORAGE_KEY}.${i}`); i += 1) text += values.get(`${STORAGE_KEY}.${i}`);
  return text ? JSON.parse(Buffer.from(text.slice(7), 'base64url').toString('utf8')).refresh_token : null;
};

let server: AuthServer;
const client = () => {
  const { getAll, setAll, guardFlows } = createBrowserSessionCookies(document, window.location);
  const supabase = createBrowserClient(SUPABASE_URL, 'anon-key', {
    isSingleton: false,
    auth: { flowType: 'pkce', detectSessionInUrl: false, autoRefreshToken: false, persistSession: true },
    global: { fetch: server.fetch as typeof fetch },
    cookies: { getAll, setAll },
  });
  guardFlows(supabase.auth);
  return supabase;
};

beforeEach(() => {
  clear();
  server = new AuthServer('current');
});
afterEach(() => {
  clear();
  vi.useRealTimers();
});

describe('browser session cookies: reading and renewing', () => {
  it('the test page really keeps two copies', () => {
    put(session('a', 1), 'host');
    put(session('b', 2), 'shared');
    expect(stored(STORAGE_KEY)).toHaveLength(2);
  });

  for (const padding of [0, 4000]) {
    for (const order of [['stale', 'current'], ['current', 'stale']] as const) {
      for (const currentScope of ['host', 'shared'] as const) {
        const start = (expiry: number) => {
          server.padding = padding;
          const staleScope = currentScope === 'host' ? 'shared' : 'host';
          for (const which of order) put(session(which, which === 'stale' ? expiry - 600 : expiry, { padding }), which === 'stale' ? staleScope : currentScope);
        };
        const label = `${order[0]} first, current is ${currentScope}, padding ${padding}`;

        it(`reads the current copy and writes nothing: ${label}`, async () => {
          start(nowSeconds() + 3600);
          const before = document.cookie;
          const { data } = await client().auth.getSession();
          expect(data.session?.refresh_token).toBe('current');
          expect(server.refreshed).toEqual([]);
          expect(document.cookie).toBe(before);
        });

        it(`renews with the current token and leaves one host-only copy: ${label}`, async () => {
          start(nowSeconds() - 60);
          const { data } = await client().auth.getSession();
          expect(data.session?.refresh_token).toBe('rotated-1');
          expect(server.refreshed).toEqual(['current']);
          expect(server.reused).toEqual([]);
          const expected = cookiePairs(session('rotated-1', 1, { padding })).map(([name]) => name);
          expect(names()).toEqual(expected);
          expect(hostOnlyAfterDroppingShared()).toEqual(expected);
        });
      }
    }
  }

  it('moves a shared-only session to host-only when it renews', async () => {
    server.padding = 4000;
    put(session('current', nowSeconds() - 60, { padding: 4000 }), 'shared');
    await client().auth.getSession();
    expect(server.reused).toEqual([]);
    expect(hostOnlyAfterDroppingShared()).toEqual([`${STORAGE_KEY}.0`, `${STORAGE_KEY}.1`]);
  });

  it('a newer first chunk of the shared scope renews, although the older host-only copy is complete', async () => {
    server.padding = 4000;
    put(session('old', nowSeconds() - 900, { padding: 4000 }), 'host');
    const [head] = cookiePairs(session('current', nowSeconds() - 60, { padding: 4000 }));
    set(head[0], head[1], 'shared');
    await client().auth.getSession();
    expect(server.refreshed).toEqual(['current']);
    expect(hostOnlyAfterDroppingShared()).toEqual([`${STORAGE_KEY}.0`, `${STORAGE_KEY}.1`]);
  });

  it('a renewal of the same account leaves its older host-only names, and they are never read', async () => {
    put(session('old', nowSeconds() - 900, { padding: 7000 }), 'host');
    put(session('current', nowSeconds() - 60, { padding: 4000 }), 'shared');
    await client().auth.getSession();
    expect(server.refreshed).toEqual(['current']);
    expect(hostOnlyAfterDroppingShared()).toContain(STORAGE_KEY);
    const { data } = await client().auth.getSession();
    expect(data.session?.refresh_token).toBe('rotated-1');
    expect(server.refreshed).toEqual(['current']);
    await client().auth.signOut({ scope: 'local' });
    expect(names()).toEqual([]);
  });

  it.each([0, 4000, 7000])('a login as another account leaves nothing of the old one, padding %s', async (padding) => {
    const other = '00000000-0000-0000-0000-0000000000aa';
    put(session('other-host', nowSeconds() + 600, { padding, userId: other }), 'host');
    put(session('other-shared', nowSeconds() + 60, { padding: 4000, userId: other }), 'shared');
    set(VERIFIER_KEY, encoded('login-in-progress'), 'host');
    await client().auth.exchangeCodeForSession('oauth-code');
    expect(names()).toEqual([STORAGE_KEY]);
    expect(document.cookie).toContain(encoded(JSON.parse(Buffer.from(stored(STORAGE_KEY)[0].split('base64-')[1], 'base64url').toString('utf8'))));
  });

  it('opening a client never writes: it cannot put an older session back', () => {
    put(session('older', nowSeconds() - 600), 'host');
    put(session('old', nowSeconds() + 60), 'shared');
    const written: string[] = [];
    const late = createBrowserSessionCookies(spy((line) => written.push(line)), window.location);
    put(session('renewed-elsewhere', nowSeconds() + 3600), 'host');
    late.getAll();
    expect(written).toEqual([]);
  });

  for (const [staleScope, currentScope] of [['host', 'shared'], ['shared', 'host']] as const) {
    for (const [from, to] of [[4000, 4000], [4000, 0], [0, 4000], [7000, 4000], [4000, 7000], [0, 0]] as const) {
      it(`no single write exposes the older copy (current is ${currentScope}, padding ${from} to ${to})`, () => {
        put(session('stale', nowSeconds() - 600, { padding: from }), staleScope);
        put(session('current', nowSeconds() - 60, { padding: from }), currentScope);
        const seen: unknown[] = [];
        const { setAll, getAll } = createBrowserSessionCookies(spy(() => {
          const token = accessTokenOf(resolveSessionCookies(parseCookiePairs(document.cookie)), STORAGE_KEY);
          seen.push(token === renewed.access_token ? 'renewed' : token === current.access_token ? 'current' : token);
        }), window.location);
        const renewed = session('renewed', nowSeconds() + 3600, { padding: to });
        const current = session('current', nowSeconds() - 60, { padding: from });
        const keep = cookiePairs(renewed);
        const gone = getAll().map(({ name }) => name).filter((name) => name.startsWith(STORAGE_KEY) && !keep.some(([kept]) => kept === name));
        setAll([...gone.map((name) => ({ name, value: '', options: { path: '/', maxAge: 0 } })), ...keep.map(([name, value]) => ({ name, value, options: { path: '/' } }))]);
        // 새 세션이 다 써지기 전에는 방금 갱신한 것(재사용 허용 시간 안)이고, 그 뒤로는 새것이다. 오래전에 쓴 사본은 한 번도 나오지 않는다.
        expect(seen.length).toBeGreaterThan(1);
        expect(new Set(seen).has('renewed')).toBe(true);
        expect(seen.filter((token) => token !== 'renewed' && token !== 'current')).toEqual([]);
        expect(seen[seen.length - 1]).toBe('renewed');
        expect(hostOnlyAfterDroppingShared()).toEqual(expect.arrayContaining(keep.map(([name]) => name)));
        expect(accessTokenOf(resolveSessionCookies(parseCookiePairs(document.cookie)), STORAGE_KEY)).toBe(renewed.access_token);
      });
    }
  }

  for (const currentScope of ['host', 'shared'] as const) {
    it(`a new first chunk that no old chunk completes never exposes the older copy (current is ${currentScope})`, () => {
      // 옛 두 사본의 뒷조각은 닫는 괄호뿐이고, 새 세션의 첫 조각은 글자 안에서 끝난다
      const [stale, current] = [closing('stale', nowSeconds() - 600), closing('current', nowSeconds() - 60)];
      const renewed = session('renewed', nowSeconds() + 3600, { padding: 4000 });
      const keep = cookiePairs(renewed);
      for (const [name, value] of stale) set(name, value, currentScope === 'host' ? 'shared' : 'host');
      for (const [name, value] of current) set(name, value, currentScope);
      expect([joins(keep[0][1], stale[1][1]), joins(keep[0][1], current[1][1])]).toEqual([false, false]);
      const tokens: (string | null)[] = [];
      const { setAll } = createBrowserSessionCookies(spy(() => tokens.push(accessTokenOf(resolveSessionCookies(parseCookiePairs(document.cookie)), STORAGE_KEY))), window.location);
      setAll(keep.map(([name, value]) => ({ name, value, options: { path: '/' } })));
      expect(tokens.every((token) => token === renewed.access_token)).toBe(true);
      expect(tokens.length).toBeGreaterThanOrEqual(keep.length);
      expect(hostOnlyAfterDroppingShared()).toEqual(keep.map(([name]) => name));
    });
  }

  it('writes only the session itself', () => {
    const written: string[] = [];
    const { setAll } = createBrowserSessionCookies(spy((line) => written.push(line.split('=')[0])), window.location);
    const two = cookiePairs(session('two', nowSeconds() + 3600, { padding: 4000 }));
    setAll(two.map(([name, value]) => ({ name, value, options: { path: '/' } })));
    expect(written).toEqual([...two, ...two].map(([name]) => name));
  });

  // 갱신(한 조각씩)과 다른 탭의 콜백 응답(한꺼번에)이 어떤 순서로 겹쳐도 세션 하나가 온전히 읽힌다
  const at = { old: nowSeconds() - 600, current: nowSeconds() - 60, renewed: nowSeconds() + 3600, login: nowSeconds() + 3700 };
  const shapes: Record<string, (name: string, expiry: number) => [string, string][]> = {
    'one cookie': (name, expiry) => cookiePairs(session(name, expiry)),
    'two chunks': (name, expiry) => cookiePairs(session(name, expiry, { padding: 4000 })),
    'a closing tail': closing,
    'three chunks': (name, expiry) => cookiePairs(session(name, expiry, { padding: 7000 })),
  };
  for (const [renewalShape, renewal] of Object.entries(shapes)) for (const [loginShape, login] of Object.entries(shapes)) for (const oldShared of [null, 'one cookie', 'two chunks', 'a closing tail']) {
    it(`a renewal (${renewalShape}) and a login in another tab (${loginShape}), old shared copy: ${oldShared}`, () => {
      const renewed = renewal('renewed', at.renewed);
      const loggedIn = login('login', at.login);
      for (let position = 0; position <= renewed.length * 2 + 4; position += 1) {
        clear();
        if (oldShared) for (const [name, value] of shapes[oldShared]('old', at.old)) set(name, value, 'shared');
        for (const [name, value] of shapes['two chunks']('current', at.current)) set(name, value, 'host');
        let writes = 0;
        let headWritten = false;
        let afterHead: boolean | null = null;
        const callback = () => {
          afterHead = headWritten;
          // 서버는 요청에 실려 온 이름을 정리하고 새 세션을 쓴다
          const obsolete = [...new Set(names())].filter((name) => !loggedIn.some(([kept]) => kept === name));
          for (const name of obsolete) document.cookie = `${name}=; Path=/; Max-Age=0`;
          for (const name of [...obsolete, ...loggedIn.map(([kept]) => kept)]) document.cookie = `${name}=; Path=/; Domain=.picnic.fan; Max-Age=0`;
          for (const [name, value] of loggedIn) set(name, value, 'host');
        };
        const { setAll, getAll } = createBrowserSessionCookies(spy((line) => {
          if (line.startsWith(`${renewed[0][0]}=base64`)) headWritten = true;
          writes += 1;
          if (writes === position) callback();
        }), window.location);
        const gone = getAll().map(({ name }) => name).filter((name) => name.startsWith(STORAGE_KEY) && !renewed.some(([kept]) => kept === name));
        if (position === 0) callback();
        setAll([...gone.map((name) => ({ name, value: '', options: { path: '/', maxAge: 0 } })), ...renewed.map(([name, value]) => ({ name, value, options: { path: '/' } }))]);
        if (afterHead === null) break; // 갱신이 이미 끝난 자리다
        expect([position, refreshTokenNow()]).toEqual([position, expect.stringMatching(/^(renewed|login)$/)]);
        if (afterHead) expect([position, refreshTokenNow()]).toEqual([position, 'login']);
      }
    });
  }

  it.each([null, 0, 4000])('the end of a renewal does not delete the login that another tab has just finished (old shared copy: %s)', (oldShared) => {
    if (oldShared !== null) put(session('stale', nowSeconds() - 600, { padding: oldShared }), 'shared');
    put(session('current', nowSeconds() - 60, { padding: 4000 }), 'host');
    const renewed = cookiePairs(session('renewed', nowSeconds() + 3600, { padding: 4000 }));
    const login = session('login-of-another-tab', nowSeconds() + 7200);
    let done = false;
    const { setAll } = createBrowserSessionCookies(spy((line) => {
      // 새 조각이 다 써진 직후, 마지막 정리 앞에서 다른 탭의 콜백 응답이 도착한다
      if (done || !line.startsWith(`${renewed[1][0]}=base64`) && !line.startsWith(`${renewed[1][0]}=${renewed[1][1]}`)) return;
      done = true;
      for (const [name] of renewed) document.cookie = `${name}=; Path=/; Max-Age=0`;
      put(login, 'host');
    }), window.location);
    const gone = oldShared === 0 ? [{ name: STORAGE_KEY, value: '', options: { path: '/', maxAge: 0 } }] : [];
    setAll([...gone, ...renewed.map(([name, value]) => ({ name, value, options: { path: '/' } }))]);
    expect(done).toBe(true);
    expect(accessTokenOf(resolveSessionCookies(parseCookiePairs(document.cookie)), STORAGE_KEY)).toBe(login.access_token);
    expect(names()).toEqual([STORAGE_KEY]);
  });

  it.each([1, 2])('a renewal that stops after %s writes leaves the new session readable, and the next write makes it whole', (done) => {
    put(session('stale', nowSeconds() - 600, { padding: 4000 }), 'shared');
    for (const [name, value] of closing('current', nowSeconds() - 60)) set(name, value, 'host');
    const renewed = session('renewed', nowSeconds() + 3600, { padding: 7000 });
    let budget = done;
    const broken = { get cookie() { return document.cookie; }, set cookie(line: string) { budget -= 1; if (budget < 0) throw new Error('closed'); document.cookie = line; } } as Document;
    const { setAll } = createBrowserSessionCookies(broken, window.location);
    expect(() => setAll(cookiePairs(renewed).map(([name, value]) => ({ name, value, options: { path: '/' } })))).toThrow('closed');
    expect(accessTokenOf(resolveSessionCookies(parseCookiePairs(document.cookie)), STORAGE_KEY)).toBe(renewed.access_token);

    const next = createBrowserSessionCookies(document, window.location);
    const later = session('later', nowSeconds() + 7200, { padding: 4000 });
    const keep = cookiePairs(later);
    const gone = next.getAll().map(({ name }) => name).filter((name) => name.startsWith(STORAGE_KEY) && !keep.some(([kept]) => kept === name));
    next.setAll([...gone.map((name) => ({ name, value: '', options: { path: '/', maxAge: 0 } })), ...keep.map(([name, value]) => ({ name, value, options: { path: '/' } }))]);
    expect(resolveSessionCookies(parseCookiePairs(document.cookie)).values).toEqual(new Map(keep));
    // 같은 계정의 갱신이 남긴 이름까지 로그아웃이 지운다
    const last = createBrowserSessionCookies(document, window.location);
    last.setAll(last.getAll().map(({ name }) => ({ name, value: '', options: { path: '/', maxAge: 0 } })));
    expect(names()).toEqual([]);
    expect(hostOnlyAfterDroppingShared()).toEqual([]);
  });

  it('writes Secure host-only cookies first and then expires the shared copy', () => {
    const written: string[] = [];
    const { setAll } = createBrowserSessionCookies(spy((line) => written.push(line)), window.location);
    setAll([{ name: STORAGE_KEY, value: encoded(session('new', nowSeconds() + 3600)), options: { path: '/', sameSite: 'lax', maxAge: 34560000, domain: '.picnic.fan' } }]);
    expect(written).toEqual([
      expect.stringMatching(new RegExp(`^${STORAGE_KEY}=base64-.*; Path=/; Max-Age=34560000; Secure; SameSite=Lax$`)),
      `${STORAGE_KEY}=; Path=/; Domain=.picnic.fan; Max-Age=0; SameSite=Lax`,
    ]);
  });

  it('expires nothing shared on another host', () => {
    const written: string[] = [];
    const { setAll } = createBrowserSessionCookies(spy((line) => written.push(line)), { hostname: 'picnic-web-git-x.vercel.app', protocol: 'https:' } as Location);
    setAll([{ name: STORAGE_KEY, value: 'new', options: { path: '/' } }]);
    expect(written).toEqual([`${STORAGE_KEY}=new; Path=/`]);
  });

  it('signs out at both scopes', async () => {
    put(session('stale', nowSeconds() - 600), 'shared');
    put(session('current', nowSeconds() + 3600), 'host');
    await client().auth.signOut({ scope: 'local' });
    expect(names()).toEqual([]);
  });

  it('leaves the session of another project alone', async () => {
    set('sb-other-auth-token', encoded(session('other', nowSeconds() - 900)), 'shared');
    put(session('current', nowSeconds() - 60), 'shared');
    await client().auth.getSession();
    expect(stored('sb-other-auth-token')).toHaveLength(1);
    expect(hostOnlyAfterDroppingShared()).toEqual([STORAGE_KEY]);
  });

  it('works without cookies', () => {
    const blocked = { get cookie(): string { throw new Error('blocked'); }, set cookie(_: string) { throw new Error('blocked'); } } as unknown as Document;
    expect(() => createBrowserSessionCookies(blocked, window.location)).not.toThrow();
  });
});

describe('browser session cookies: the verifier of a login in progress', () => {
  const pending = () => {
    set(VERIFIER_KEY, encoded('login-in-progress'), 'host');
    set(SLOT, encoded('slot'), 'host');
  };

  it('a tab that drops a revoked session keeps it', async () => {
    server = new AuthServer(null);
    put(session('revoked', nowSeconds() - 60), 'host');
    pending();
    await client().auth.getSession();
    expect(server.refreshed).toEqual(['revoked']);
    expect(names()).toEqual([VERIFIER_KEY, SLOT].sort());
  });

  it('a tab without a session keeps it, however long it slept', async () => {
    pending();
    const supabase = client();
    await supabase.auth.signOut({ scope: 'local' });
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 3600_000);
    await supabase.auth.signOut({ scope: 'local' });
    expect(names()).toEqual([VERIFIER_KEY, SLOT].sort());
  });

  it('an exchange that starts while the client drops a revoked session succeeds', async () => {
    server = new AuthServer(null);
    put(session('revoked', nowSeconds() - 60), 'host');
    set(VERIFIER_KEY, encoded('login-in-progress'), 'host');
    const { data, error } = await client().auth.exchangeCodeForSession('oauth-code');
    expect(error).toBeNull();
    expect(data.session?.refresh_token).toBe('login-1');
    expect(server.refreshed).toEqual(['revoked']);
  });

  it('the exchange removes its verifier, and nothing can be removed after it', async () => {
    set(VERIFIER_KEY, encoded('login-in-progress'), 'host');
    const supabase = client();
    await supabase.auth.exchangeCodeForSession('oauth-code');
    expect(server.exchanged).toBe(1);
    expect(names()).toEqual([STORAGE_KEY]);
    set(VERIFIER_KEY, encoded('another-tab'), 'host');
    await supabase.auth.signOut({ scope: 'local' });
    expect(names()).toEqual([VERIFIER_KEY]);
  });

  it('a login starts with one host-only verifier even if an old shared one exists', async () => {
    set(VERIFIER_KEY, encoded('old'), 'shared');
    await client().auth.signInWithOAuth({ provider: 'google', options: { skipBrowserRedirect: true, redirectTo: 'https://www.picnic.fan/auth/callback/google' } });
    expect(stored(VERIFIER_KEY)).toHaveLength(1);
    expect(stored(VERIFIER_KEY)[0]).not.toContain(encoded('old'));
    expect(hostOnlyAfterDroppingShared()).toContain(VERIFIER_KEY);
  });

  it('many login starts do not pile up verifiers', async () => {
    const supabase = client();
    for (let i = 0; i < 12; i += 1) await supabase.auth.signInWithOAuth({ provider: 'google', options: { skipBrowserRedirect: true, redirectTo: 'https://www.picnic.fan/auth/callback/google' } });
    expect(names().length).toBeLessThanOrEqual(8);
  });

  it('the guard keeps the results and the errors of the methods, and waits for the initialization', async () => {
    const { guardFlows } = createBrowserSessionCookies(document, window.location);
    const order: string[] = [];
    const auth = {
      initialize: async () => { await Promise.resolve(); order.push('initialized'); throw new Error('init'); },
      exchangeCodeForSession: async (code: string) => { order.push('exchange'); return `got ${code}`; },
      signInWithOAuth: async () => { throw new Error('no'); },
    };
    guardFlows(auth);
    expect(await auth.exchangeCodeForSession('x')).toBe('got x');
    expect(order).toEqual(['initialized', 'exchange']);
    await expect(auth.signInWithOAuth()).rejects.toThrow('no');
  });
});
