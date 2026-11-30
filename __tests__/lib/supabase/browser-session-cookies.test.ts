// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.picnic.fan/ko/vote"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserClient } from '@supabase/ssr';
import { createBrowserSessionCookies } from '@/lib/supabase/browser-session-cookies';
import { parseCookiePairs, resolveSessionCookies } from '@/lib/supabase/session-cookies';
import { AuthServer, cookiePairs, encoded, nowSeconds, session, STORAGE_KEY, SUPABASE_URL, VERIFIER_KEY, type FixtureSession } from '../../helpers/auth-session-fixture';

const put = (value: FixtureSession, scope: 'host' | 'shared') => {
  for (const [name, text] of cookiePairs(value)) document.cookie = `${name}=${text}; Path=/; Max-Age=1000${scope === 'shared' ? '; Domain=.picnic.fan' : ''}`;
};
const stored = (name: string) => document.cookie.split('; ').filter((pair) => pair.startsWith(`${name}=`));
const names = () => document.cookie.split('; ').filter(Boolean).map((pair) => pair.split('=')[0]).filter((name) => name.includes('auth-token')).sort();
/** `.picnic.fan` 사본을 지운 뒤 남는 것이 호스트 전용 사본이다. */
const hostOnlyAfterDroppingShared = () => {
  for (const name of new Set(names())) document.cookie = `${name}=; Path=/; Domain=.picnic.fan; Max-Age=0`;
  return names();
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

const clear = () => {
  for (const name of new Set(document.cookie.split('; ').map((pair) => pair.split('=')[0]))) {
    document.cookie = `${name}=; Path=/; Max-Age=0`;
    document.cookie = `${name}=; Path=/; Domain=.picnic.fan; Max-Age=0`;
  }
};
beforeEach(() => {
  clear();
  server = new AuthServer('current');
});
afterEach(() => {
  clear();
  vi.unstubAllGlobals();
});

describe('browser session cookies', () => {
  it('the test page really keeps two copies', () => {
    put(session('a', 1), 'host');
    put(session('b', 2), 'shared');
    expect(stored(STORAGE_KEY)).toHaveLength(2);
  });

  for (const padding of [0, 4000]) {
    for (const order of [['stale', 'current'], ['current', 'stale']] as const) {
      for (const currentScope of ['host', 'shared'] as const) {
        it(`uses and keeps only the current copy: ${order[0]} first, current is ${currentScope}, padding ${padding}`, async () => {
          server.padding = padding;
          const staleScope = currentScope === 'host' ? 'shared' : 'host';
          for (const which of order) {
            put(session(which, nowSeconds() + (which === 'stale' ? -600 : 3600), { padding }), which === 'stale' ? staleScope : currentScope);
          }
          const { data } = await client().auth.getSession();
          expect(data.session?.refresh_token).toBe('current');
          expect(server.refreshed).toEqual([]);
          const expected = cookiePairs(session('current', 1, { padding })).map(([name]) => name);
          expect(names()).toEqual(expected);
          expect(hostOnlyAfterDroppingShared()).toEqual(expected);
        });
      }
    }
  }

  it('moves a shared-only session to host-only when it refreshes', async () => {
    server.padding = 4000;
    put(session('current', nowSeconds() - 60, { padding: 4000 }), 'shared');
    const { data } = await client().auth.getSession();
    expect(data.session?.refresh_token).toBe('rotated-1');
    expect(server.reused).toEqual([]);
    expect(hostOnlyAfterDroppingShared()).toEqual([`${STORAGE_KEY}.0`, `${STORAGE_KEY}.1`]);
  });

  it('does not rewrite a single ordinary copy', () => {
    put(session('current', nowSeconds() + 3600), 'shared');
    const before = document.cookie;
    createBrowserSessionCookies(document, window.location);
    expect(document.cookie).toBe(before);
    expect(hostOnlyAfterDroppingShared()).toEqual([]);
  });

  it('removes leftovers of a longer session', () => {
    put(session('old', nowSeconds() - 600, { padding: 7000 }), 'shared');
    put(session('current', nowSeconds() + 3600, { padding: 4000 }), 'host');
    createBrowserSessionCookies(document, window.location);
    expect(names()).toEqual([`${STORAGE_KEY}.0`, `${STORAGE_KEY}.1`]);
    expect(hostOnlyAfterDroppingShared()).toEqual([`${STORAGE_KEY}.0`, `${STORAGE_KEY}.1`]);
  });

  it.each([
    ['old shared, new host', 'shared', 'host'], ['new shared, old host', 'host', 'shared'],
  ] as const)('never mixes two copies whose chunks were created in different orders: %s', (_label, staleScope, currentScope) => {
    const mark = (name: string, expiry: number) => session(name, expiry, { padding: 4000, name, userId: `00000000-0000-0000-0000-00000000000${name.length % 10}` });
    const stale = mark('stale', nowSeconds() - 600);
    const current = mark('current', nowSeconds() + 3600);
    const set = ([name, text]: [string, string], scope: string) => { document.cookie = `${name}=${text}; Path=/; Max-Age=1000${scope === 'shared' ? '; Domain=.picnic.fan' : ''}`; };
    const [s0, s1] = cookiePairs(stale);
    const [c0, c1] = cookiePairs(current);
    set(s0, staleScope); set(c0, currentScope); set(c1, currentScope); set(s1, staleScope);
    createBrowserSessionCookies(document, window.location);
    const text = [0, 1].map((i) => stored(`${STORAGE_KEY}.${i}`).map((pair) => pair.slice(pair.indexOf('=') + 1)).join('|')).join('');
    expect(JSON.parse(Buffer.from(text.slice(7), 'base64url').toString('utf8'))).toEqual(current);
  });

  it('leaves two different tokens of the same second alone', () => {
    const expiry = nowSeconds() + 3600;
    put(session('host-copy', expiry), 'host');
    put(session('shared-copy', expiry), 'shared');
    const before = document.cookie;
    createBrowserSessionCookies(document, window.location);
    expect(document.cookie).toBe(before);
  });

  it('keeps a newer first chunk of the shared scope whose unchanged rest is only host-only', () => {
    const current = session('gen-2', nowSeconds() + 3600, { padding: 4000 });
    put(session('gen-1', nowSeconds() - 60, { padding: 4000 }), 'host');
    const [head] = cookiePairs(current);
    document.cookie = `${head[0]}=${head[1]}; Path=/; Max-Age=1000; Domain=.picnic.fan`;
    createBrowserSessionCookies(document, window.location);
    expect(hostOnlyAfterDroppingShared()).toEqual(cookiePairs(current).map(([name]) => name));
    expect(document.cookie).toBe(cookiePairs(current).map(([name, value]) => `${name}=${value}`).join('; '));
  });

  for (const [staleScope, currentScope] of [['host', 'shared'], ['shared', 'host']] as const) {
    it(`the current session is readable after every single write of the cleanup (current is ${currentScope})`, () => {
      put(session('stale', nowSeconds() - 600, { padding: 7000 }), staleScope);
      put(session('current', nowSeconds() + 3600, { padding: 4000 }), currentScope);
      const seen: unknown[] = [];
      const readable = () => {
        const { values } = resolveSessionCookies(parseCookiePairs(document.cookie));
        const text = Array.from({ length: values.size }, (_, i) => values.get(`${STORAGE_KEY}.${i}`)).join('');
        seen.push(JSON.parse(Buffer.from(text.slice(7), 'base64url').toString('utf8')).refresh_token);
      };
      const doc = { get cookie() { return document.cookie; }, set cookie(line: string) { document.cookie = line; readable(); } } as Document;
      createBrowserSessionCookies(doc, window.location);
      expect(seen.length).toBeGreaterThan(3);
      expect(new Set(seen)).toEqual(new Set(['current']));
    });
  }

  it('cleans one project without touching another', () => {
    put(session('stale', nowSeconds() - 600), 'shared');
    put(session('current', nowSeconds() + 3600), 'host');
    document.cookie = `sb-other-auth-token=${encoded(session('other', nowSeconds() - 900))}; Path=/; Max-Age=1000; Domain=.picnic.fan`;
    createBrowserSessionCookies(document, window.location);
    expect(stored(STORAGE_KEY)).toHaveLength(1);
    expect(stored('sb-other-auth-token')).toHaveLength(1);
    // 다른 프로젝트의 쿠키는 있던 범위에 그대로 있다
    expect(hostOnlyAfterDroppingShared()).toEqual([STORAGE_KEY]);
  });

  it('cleans two projects at once', () => {
    for (const name of [STORAGE_KEY, 'sb-other-auth-token']) {
      document.cookie = `${name}=${encoded(session('stale', nowSeconds() - 600))}; Path=/; Max-Age=1000; Domain=.picnic.fan`;
      document.cookie = `${name}=${encoded(session('current', nowSeconds() + 3600))}; Path=/; Max-Age=1000`;
    }
    createBrowserSessionCookies(document, window.location);
    expect(stored('sb-other-auth-token')).toHaveLength(1);
    expect(stored(STORAGE_KEY)).toHaveLength(1);
  });

  it('gives up for this time when something changes while it reads', () => {
    put(session('stale', nowSeconds() - 600), 'shared');
    put(session('current', nowSeconds() + 3600), 'host');
    let reads = 0;
    const written: string[] = [];
    const doc = { get cookie() { reads += 1; return reads === 1 ? document.cookie : `${document.cookie}; changed=1`; }, set cookie(line: string) { written.push(line); } } as Document;
    createBrowserSessionCookies(doc, window.location);
    expect(written).toEqual([]);
  });

  it('a tab that drops a revoked session keeps the verifier of a login in another tab', async () => {
    server = new AuthServer(null);
    put(session('revoked', nowSeconds() - 60), 'host');
    document.cookie = `${VERIFIER_KEY}=${encoded('login-in-progress')}; Path=/; Max-Age=1000`;
    await client().auth.getSession();
    expect(server.refreshed).toEqual(['revoked']);
    expect(names()).toEqual([VERIFIER_KEY]);
  });

  it('a tab without a session keeps the verifier too, however long it slept', async () => {
    document.cookie = `${VERIFIER_KEY}=${encoded('login-in-progress')}; Path=/; Max-Age=100000`;
    document.cookie = `${STORAGE_KEY}-flow-abcdefgh12-code-verifier=${encoded('slot')}; Path=/; Max-Age=100000`;
    const supabase = client();
    await supabase.auth.signOut({ scope: 'local' });
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 3600_000);
    await supabase.auth.signOut({ scope: 'local' });
    vi.useRealTimers();
    expect(names()).toEqual([VERIFIER_KEY, `${STORAGE_KEY}-flow-abcdefgh12-code-verifier`].sort());
  });

  it('many login starts do not pile up verifiers', async () => {
    const supabase = client();
    for (let i = 0; i < 12; i += 1) await supabase.auth.signInWithOAuth({ provider: 'google', options: { skipBrowserRedirect: true, redirectTo: 'https://www.picnic.fan/auth/callback/google' } });
    expect(names().length).toBeLessThanOrEqual(8);
  });

  it('the guard keeps the results and the errors of the methods', async () => {
    const { guardFlows } = createBrowserSessionCookies(document, window.location);
    const auth = { exchangeCodeForSession: async (code: string) => `got ${code}`, signInWithOAuth: async () => { throw new Error('no'); } };
    guardFlows(auth);
    expect(await auth.exchangeCodeForSession('x')).toBe('got x');
    await expect(auth.signInWithOAuth()).rejects.toThrow('no');
  });

  it('the code exchange removes its verifier', async () => {
    document.cookie = `${VERIFIER_KEY}=${encoded('login-in-progress')}; Path=/; Max-Age=1000`;
    const supabase = client();
    await supabase.auth.exchangeCodeForSession('oauth-code');
    expect(server.exchanged).toBe(1);
    expect(names()).toEqual([STORAGE_KEY]);
    // 교환이 끝나면 다시 지우지 못한다
    document.cookie = `${VERIFIER_KEY}=${encoded('another-tab')}; Path=/; Max-Age=1000`;
    await supabase.auth.signOut({ scope: 'local' });
    expect(names()).toEqual([VERIFIER_KEY]);
  });

  it('keeps the session across a browser restart after the cleanup', () => {
    put(session('stale', nowSeconds() - 600), 'host');
    put(session('current', nowSeconds() + 3600), 'shared');
    const written: string[] = [];
    const doc = { get cookie() { return document.cookie; }, set cookie(line: string) { written.push(line); document.cookie = line; } } as Document;
    createBrowserSessionCookies(doc, window.location);
    expect(written).toEqual([
      expect.stringMatching(new RegExp(`^${STORAGE_KEY}=base64-.*; Max-Age=34560000; Secure; SameSite=Lax$`)),
      `${STORAGE_KEY}=; Path=/; Domain=.picnic.fan; Max-Age=0; SameSite=Lax`,
    ]);
  });

  it('signs out at both scopes', async () => {
    put(session('stale', nowSeconds() - 600), 'shared');
    put(session('current', nowSeconds() + 3600), 'host');
    await client().auth.signOut({ scope: 'local' });
    expect(names()).toEqual([]);
  });

  it('starts a login with one host-only verifier even if an old shared one exists', async () => {
    document.cookie = `${VERIFIER_KEY}=${encoded('old')}; Path=/; Domain=.picnic.fan; Max-Age=1000`;
    await client().auth.signInWithOAuth({ provider: 'google', options: { skipBrowserRedirect: true, redirectTo: 'https://www.picnic.fan/auth/callback/google' } });
    expect(stored(VERIFIER_KEY)).toHaveLength(1);
    expect(stored(VERIFIER_KEY)[0]).not.toContain(encoded('old'));
    expect(hostOnlyAfterDroppingShared()).toContain(VERIFIER_KEY);
  });

  it('joins a session whose chunks are spread over both scopes', () => {
    const [first, second] = cookiePairs(session('split', nowSeconds() + 3600, { padding: 4000 }));
    document.cookie = `${STORAGE_KEY}=base64-damaged; Path=/; Max-Age=1000`;
    document.cookie = `${first[0]}=${first[1]}; Path=/; Max-Age=1000`;
    document.cookie = `${second[0]}=${second[1]}; Path=/; Max-Age=1000; Domain=.picnic.fan`;
    createBrowserSessionCookies(document, window.location);
    expect(hostOnlyAfterDroppingShared()).toEqual([first[0], second[0]]);
    expect(document.cookie).toContain(second[1]);
  });

  it('removes the leftover chunks of its own copy', () => {
    put(session('longer', nowSeconds() - 600, { padding: 7000 }), 'host');
    put(session('current', nowSeconds() + 3600, { padding: 4000 }), 'host');
    createBrowserSessionCookies(document, window.location);
    expect(names()).toEqual([`${STORAGE_KEY}.0`, `${STORAGE_KEY}.1`]);
  });

  it('moves a short shared session over a longer old host-only one', () => {
    put(session('old', nowSeconds() - 600, { padding: 7000 }), 'host');
    put(session('current', nowSeconds() + 3600), 'shared');
    createBrowserSessionCookies(document, window.location);
    expect(names()).toEqual([STORAGE_KEY]);
    expect(hostOnlyAfterDroppingShared()).toEqual([STORAGE_KEY]);
  });

  it('touches nothing on another host', () => {
    put(session('a', nowSeconds() - 600), 'shared');
    put(session('b', nowSeconds() + 3600), 'host');
    const before = document.cookie;
    const written: string[] = [];
    const doc = { get cookie() { return document.cookie; }, set cookie(line: string) { written.push(line); } } as Document;
    createBrowserSessionCookies(doc, { hostname: 'picnic-web-git-x.vercel.app', protocol: 'https:' } as Location);
    expect(written).toEqual([]);
    expect(document.cookie).toBe(before);
  });

  it('leaves other cookies alone', () => {
    document.cookie = 'locale=ko; Path=/';
    put(session('stale', nowSeconds() - 600), 'shared');
    put(session('current', nowSeconds() + 3600), 'host');
    createBrowserSessionCookies(document, window.location);
    expect(document.cookie).toContain('locale=ko');
  });

  it('does not throw when cookies are blocked', () => {
    const blocked = { get cookie(): string { throw new Error('blocked'); }, set cookie(_: string) { throw new Error('blocked'); } } as unknown as Document;
    expect(() => createBrowserSessionCookies(blocked, window.location)).not.toThrow();
  });
});
