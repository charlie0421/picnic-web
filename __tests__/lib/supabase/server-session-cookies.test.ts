// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies';
import { MutableRequestCookiesAdapter, RequestCookiesAdapter, appendMutableCookies } from 'next/dist/server/web/spec-extension/adapters/request-cookies';
import { AuthServer, Browser, encoded, nowSeconds, session, STORAGE_KEY, SUPABASE_URL, VERIFIER_KEY } from '../../helpers/auth-session-fixture';

/** 라우트 핸들러의 cookies(): Next 와 같은 MutableRequestCookiesAdapter. 읽기는 마지막 값, 쓰기는 이름마다 하나이고 바로 보인다. */
let requestHeaders: Headers;
let store: ReturnType<typeof MutableRequestCookiesAdapter.wrap>;
let readOnly = false;
vi.mock('next/headers', () => ({
  headers: async () => requestHeaders,
  cookies: async () => (readOnly ? RequestCookiesAdapter.seal(new RequestCookies(requestHeaders)) : store),
}));

import { createSupabaseServerClient, getServerUser, isWithdrawnUser } from '@/lib/supabase/server';

let server: AuthServer;
/** 새 요청을 시작한다. */
const request = (browser: Browser, extra: Record<string, string> = {}) => {
  requestHeaders = new Headers({ host: new URL(browser.origin).host, cookie: browser.header(), ...extra });
  store = MutableRequestCookiesAdapter.wrap(new RequestCookies(requestHeaders));
};
const open = (browser: Browser, extra: Record<string, string> = {}) => {
  request(browser, extra);
  return createSupabaseServerClient();
};
/** 라우트 핸들러의 응답. Next 가 cookies() 의 쓰기를 합친다. */
const respond = (browser: Browser) => {
  const headers = new Headers();
  appendMutableCookies(headers, store);
  browser.receive({ headers });
  return headers.getSetCookie();
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key');
  readOnly = false;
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
      const lines = respond(browser);

      expect(server.reused).toEqual([]);
      expect(server.refreshed).toEqual(['current']);
      expect(lines.join('\n')).not.toMatch(/domain=/i);

      // 다음 요청도 새 토큰을 고른다(라우트 핸들러는 `.picnic.fan` 사본을 못 지운다).
      const again = await open(browser);
      const { data } = await again.auth.getSession();
      expect(data.session?.refresh_token).toBe('rotated-1');
      expect(server.refreshed).toEqual(['current']);
    });
  }

  for (const padding of [0, 4000]) {
    it(`two clients in one request use the refreshed session, padding ${padding}`, async () => {
      server.padding = padding;
      const browser = new Browser();
      browser.put(session('stale', nowSeconds() - 600, { padding }), 'shared');
      browser.put(session('current', nowSeconds() - 60, { padding }), 'host');
      request(browser);
      const user = await getServerUser();
      await isWithdrawnUser(user!.id);
      await (await createSupabaseServerClient()).auth.getSession();
      expect(server.refreshed).toEqual(['current']);
      expect(server.reused).toEqual([]);
      respond(browser);
      expect(browser.hostSession()?.refresh_token).toBe('rotated-1');
    });
  }

  it('reads the value middleware already refreshed in this request', async () => {
    const browser = new Browser();
    browser.put(session('old', nowSeconds() - 60, {}), 'host');
    request(browser);
    store.set(STORAGE_KEY, encoded(session('refreshed-by-middleware', nowSeconds() + 3600)));
    const { data } = await (await createSupabaseServerClient()).auth.getSession();
    expect(data.session?.refresh_token).toBe('refreshed-by-middleware');
    expect(server.refreshed).toEqual([]);
  });

  it('two unreadable quoted copies give no session, not the last one', async () => {
    const browser = new Browser();
    request(browser);
    requestHeaders.set('cookie', `${STORAGE_KEY}="${encoded(session('a', nowSeconds() - 60))}"; ${STORAGE_KEY}="${encoded(session('b', nowSeconds() - 600))}"`);
    store = MutableRequestCookiesAdapter.wrap(new RequestCookies(requestHeaders));
    const { data } = await (await createSupabaseServerClient()).auth.getSession();
    expect(data.session).toBeNull();
    expect(server.refreshed).toEqual([]);
  });

  it('does not bring back a session that this request removed', async () => {
    const browser = new Browser();
    browser.put(session('old', nowSeconds() + 3600, { padding: 4000 }), 'host');
    request(browser);
    for (const name of [`${STORAGE_KEY}.0`, `${STORAGE_KEY}.1`]) store.set({ name, value: '', maxAge: 0, path: '/' });
    const { data } = await (await createSupabaseServerClient()).auth.getSession();
    expect(data.session).toBeNull();
  });

  it('reads a session of more than five chunks', async () => {
    const browser = new Browser();
    browser.put(session('six', nowSeconds() + 3600, { padding: 13000 }), 'host');
    expect(browser.scopes().length).toBeGreaterThanOrEqual(6);
    const { data } = await (await open(browser)).auth.getSession();
    expect(data.session?.refresh_token).toBe('six');
  });

  it('an API refresh of a shared-only session leaves a whole host-only session', async () => {
    server.padding = 4000;
    const browser = new Browser();
    browser.put(session('current', nowSeconds() - 60, { padding: 4000 }), 'shared');
    await (await open(browser, { 'x-forwarded-proto': 'https' })).auth.getSession();
    const lines = respond(browser);
    expect(lines.every((line) => /; Secure/i.test(line))).toBe(true);
    expect(browser.hostSession()?.refresh_token).toBe('rotated-1');
    expect(browser.hostSession()?.user.padding).toHaveLength(4000);
  });

  it('a failed refresh in an API route removes neither the session nor the login verifier', async () => {
    server = new AuthServer(null);
    vi.stubGlobal('fetch', vi.fn(server.fetch));
    const browser = new Browser();
    browser.put(session('revoked', nowSeconds() - 60, {}), 'host');
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    const before = browser.scopes();
    await (await open(browser)).auth.getSession();
    expect(respond(browser)).toEqual([]);
    expect(browser.scopes()).toEqual(before);
  });

  it('a Server Component reads the same copy and writes nothing', async () => {
    const browser = new Browser();
    browser.put(session('current', nowSeconds() + 3600, { padding: 4000 }), 'host');
    browser.put(session('stale', nowSeconds() - 600, { padding: 4000 }), 'shared');
    request(browser);
    readOnly = true;
    const { data } = await (await createSupabaseServerClient()).auth.getSession();
    expect(data.session?.refresh_token).toBe('current');
  });

  it('a Server Component that has to refresh keeps working although it cannot write', async () => {
    const browser = new Browser();
    browser.put(session('current', nowSeconds() - 60), 'host');
    request(browser);
    readOnly = true;
    const { data } = await (await createSupabaseServerClient()).auth.getSession();
    expect(data.session?.refresh_token).toBe('rotated-1');
  });

  it('a login started on the server writes its verifier host-only', async () => {
    const browser = new Browser();
    const client = await open(browser);
    await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: 'https://www.picnic.fan/auth/callback/google' } });
    respond(browser);
    expect(browser.scopes(/verifier/).length).toBeGreaterThan(0);
    expect(browser.scopes(/verifier/).every((scope) => scope.endsWith('@host'))).toBe(true);
  });
});
