// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.picnic.fan/ko/vote"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserClient } from '@supabase/ssr';
import { createBrowserSessionCookies } from '@/lib/supabase/browser-session-cookies';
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
const client = () =>
  createBrowserClient(SUPABASE_URL, 'anon-key', {
    isSingleton: false,
    auth: { flowType: 'pkce', detectSessionInUrl: false, autoRefreshToken: false, persistSession: true },
    global: { fetch: server.fetch as typeof fetch },
    cookies: createBrowserSessionCookies(document, window.location),
  });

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
    const mark = (name: string, expiry: number) => { const value = session(name, expiry, { padding: 4000 }); value.user = { ...value.user, name, padding: name[0].repeat(4000) }; return value; };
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

  it('prefers the host-only copy when both were issued in the same second', () => {
    const expiry = nowSeconds() + 3600;
    for (const order of [['host', 'shared'], ['shared', 'host']] as const) {
      clear();
      for (const scope of order) put(session(`${scope}-copy`, expiry), scope);
      createBrowserSessionCookies(document, window.location);
      expect(document.cookie).toContain(encoded(session('host-copy', expiry)));
      expect(stored(STORAGE_KEY)).toHaveLength(1);
    }
  });

  it('a tab that drops a revoked session keeps the verifier of a login in another tab', async () => {
    server = new AuthServer(null);
    put(session('revoked', nowSeconds() - 60), 'host');
    document.cookie = `${VERIFIER_KEY}=${encoded('login-in-progress')}; Path=/; Max-Age=1000`;
    await client().auth.getSession();
    expect(server.refreshed).toEqual(['revoked']);
    expect(names()).toEqual([VERIFIER_KEY]);
  });

  it('the code exchange removes its verifier', async () => {
    document.cookie = `${VERIFIER_KEY}=${encoded('login-in-progress')}; Path=/; Max-Age=1000`;
    await client().auth.exchangeCodeForSession('oauth-code');
    expect(server.exchanged).toBe(1);
    expect(names()).toEqual([STORAGE_KEY]);
  });

  it('keeps the session across a browser restart after the cleanup', () => {
    put(session('stale', nowSeconds() - 600), 'host');
    put(session('current', nowSeconds() + 3600), 'shared');
    const written: string[] = [];
    const doc = { get cookie() { return document.cookie; }, set cookie(line: string) { written.push(line); document.cookie = line; } } as Document;
    createBrowserSessionCookies(doc, window.location);
    const expiry = `${STORAGE_KEY}=; Path=/; Domain=.picnic.fan; Max-Age=0; SameSite=Lax`;
    expect(written).toEqual([expiry, expect.stringMatching(new RegExp(`^${STORAGE_KEY}=base64-.*; Max-Age=34560000; Secure; SameSite=Lax$`)), expiry]);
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

  it('keeps what it can when neither copy is readable alone', () => {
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

  it('does not rewrite its own copy when only the other scope was stale', () => {
    put(session('stale', nowSeconds() - 600), 'shared');
    put(session('current', nowSeconds() + 3600), 'host');
    const written: string[] = [];
    const doc = { get cookie() { return document.cookie; }, set cookie(line: string) { written.push(line); document.cookie = line; } } as Document;
    createBrowserSessionCookies(doc, window.location);
    expect(written).toEqual([`${STORAGE_KEY}=; Path=/; Domain=.picnic.fan; Max-Age=0; SameSite=Lax`]);
  });

  it('touches nothing on another host', () => {
    put(session('a', nowSeconds() - 600), 'shared');
    put(session('b', nowSeconds() + 3600), 'host');
    const before = document.cookie;
    createBrowserSessionCookies(document, { ...window.location, hostname: 'picnic-web-git-x.vercel.app', protocol: 'https:' } as Location);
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
