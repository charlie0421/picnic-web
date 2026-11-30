// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestCookies, ResponseCookies } from 'next/dist/server/web/spec-extension/cookies';
import { AuthServer, Browser, encoded, nowSeconds, session, STORAGE_KEY, SUPABASE_URL, VERIFIER_KEY } from '../../helpers/auth-session-fixture';

/** 라우트 핸들러의 cookies(): 읽기는 같은 이름의 마지막 값, 쓰기는 응답에 이름마다 하나. */
let requestHeaders: Headers;
let responseHeaders: Headers;
let overrides: Map<string, string>;
vi.mock('next/headers', () => ({
  headers: async () => requestHeaders,
  cookies: async () => {
    const read = new RequestCookies(requestHeaders);
    const write = new ResponseCookies(responseHeaders);
    return {
      get: (name: string) => (overrides.has(name) ? { name, value: overrides.get(name)! } : read.get(name)),
      getAll: () => read.getAll(),
      set: (cookie: never) => write.set(cookie),
    };
  },
}));

import { createSupabaseServerClient } from '@/lib/supabase/server';

let server: AuthServer;
const open = (browser: Browser) => {
  requestHeaders = new Headers({ host: new URL(browser.origin).host, cookie: browser.header() });
  return createSupabaseServerClient();
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key');
  responseHeaders = new Headers();
  overrides = new Map();
  server = new AuthServer('current');
  vi.stubGlobal('fetch', vi.fn(server.fetch));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('createSupabaseServerClient session cookies', () => {
  for (const padding of [0, 4000]) {
    it.each([['stale', 'current'], ['current', 'stale']])(`refreshes with the current token only (%s first), padding ${padding}`, async (...order) => {
      server.padding = padding;
      const browser = new Browser();
      for (const which of order) {
        browser.put(session(which, nowSeconds() - (which === 'stale' ? 600 : 60), { padding }), which === 'stale' ? 'shared' : 'host');
      }
      const client = await open(browser);
      await client.auth.getSession();
      browser.receive({ headers: responseHeaders });

      expect(server.reused).toEqual([]);
      expect(server.refreshed).toEqual(['current']);
      expect(responseHeaders.getSetCookie().join('\n')).not.toMatch(/domain=/i);

      // 다음 요청도 새 토큰을 고른다(라우트 핸들러는 `.picnic.fan` 사본을 못 지운다).
      const again = await open(browser);
      const { data } = await again.auth.getSession();
      expect(data.session?.refresh_token).toBe('rotated-1');
      expect(server.refreshed).toEqual(['current']);
    });
  }

  it('reads the value middleware already refreshed in this request', async () => {
    const browser = new Browser();
    browser.put(session('old', nowSeconds() - 60, {}), 'host');
    overrides.set(STORAGE_KEY, encoded(session('refreshed-by-middleware', nowSeconds() + 3600)));
    const { data } = await (await open(browser)).auth.getSession();
    expect(data.session?.refresh_token).toBe('refreshed-by-middleware');
    expect(server.refreshed).toEqual([]);
  });

  it('a failed refresh in an API route does not remove the login verifier', async () => {
    server = new AuthServer(null);
    vi.stubGlobal('fetch', vi.fn(server.fetch));
    const browser = new Browser();
    browser.put(session('revoked', nowSeconds() - 60, {}), 'host');
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    await (await open(browser)).auth.getSession();
    browser.receive({ headers: responseHeaders });
    expect(browser.scopes()).toEqual([`${VERIFIER_KEY}@host`]);
  });

  it('a login started on the server writes its verifier host-only', async () => {
    const browser = new Browser();
    const client = await open(browser);
    await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: 'https://www.picnic.fan/auth/callback/google' } });
    browser.receive({ headers: responseHeaders });
    expect(browser.scopes(/verifier/).length).toBeGreaterThan(0);
    expect(browser.scopes(/verifier/).every((scope) => scope.endsWith('@host'))).toBe(true);
  });
});
