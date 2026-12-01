// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies';
import { AuthServer, Browser, encoded, nowSeconds, session, SITE, STORAGE_KEY, SUPABASE_URL, VERIFIER_KEY } from '../../helpers/auth-session-fixture';

let requestHeaders: Headers;
vi.mock('next/headers', () => ({
  cookies: async () => new RequestCookies(requestHeaders),
  headers: async () => requestHeaders,
}));

import { GET } from '@/app/api/auth/callback/route';

let server: AuthServer;
const signIn = async (browser: Browser, next = '/ko/vote') => {
  requestHeaders = new Headers({ host: new URL(browser.origin).host, cookie: browser.header() });
  const response = await GET(new Request(`${browser.origin}/api/auth/callback?code=oauth-code&next=${encodeURIComponent(next)}`, { headers: requestHeaders }));
  browser.receive(response);
  return response;
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key');
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', SITE);
  server = new AuthServer(null);
  vi.stubGlobal('fetch', vi.fn(server.fetch));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('/api/auth/callback session cookie scope', () => {
  for (const padding of [0, 4000]) {
    it(`leaves one host-only copy after a login over two old copies, padding ${padding}`, async () => {
      server.padding = padding;
      const browser = new Browser();
      browser.put(session('old-shared', nowSeconds() - 900, { padding: 7000 }), 'shared');
      browser.put(session('old-host', nowSeconds() - 300, { padding: 4000 }), 'host');
      browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');

      const response = await signIn(browser);

      expect(server.exchanged).toBe(1);
      expect(server.refreshed).toEqual([]); // 곧 바뀔 세션을 교환과 동시에 갱신하지 않는다
      expect(response.headers.get('location')).toBe(`${SITE}/ko/vote`);
      expect(browser.scopes().every((scope) => scope.endsWith('@host'))).toBe(true);
      expect(browser.scopes(/verifier/)).toEqual([]);
      expect(browser.hostSession()?.refresh_token).toBe('login-1');
      expect(browser.hostSession()?.user.padding).toHaveLength(padding);
    });
  }

  it('keeps the Secure attribute on https', async () => {
    const browser = new Browser();
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    const response = await signIn(browser);
    const line = response.headers.getSetCookie().find((entry) => entry.startsWith(`${STORAGE_KEY}=base64-`))!;
    expect(line).toMatch(/; Secure/i);
    expect(line).not.toMatch(/domain=/i);
  });

  it('writes a plain host-only cookie on localhost', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');
    const browser = new Browser('http://localhost:3000');
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    const response = await signIn(browser);
    expect(browser.hostSession()?.refresh_token).toBe('login-1');
    expect(response.headers.getSetCookie().join('\n')).not.toMatch(/domain=|secure/i);
  });

  it.each([204, 500])('a login that could not be checked is dropped alone (logout %s)', async (logoutStatus) => {
    server.profileFails = true;
    server.logoutStatus = logoutStatus;
    const browser = new Browser();
    browser.put(session('before', nowSeconds() + 3000), 'host');
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    const response = await signIn(browser, '/ja/vote');
    expect(response.headers.get('location')).toBe(`${SITE}/ja/login/error?reason=check_failed`);
    expect(server.exchanged).toBe(1);
    expect(server.logoutScopes).toEqual(['local']); // 다른 기기의 세션은 끊지 않는다
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(browser.hostSession()?.refresh_token).toBe('before');
  });

  it('a withdrawn account is logged out everywhere', async () => {
    server.withdrawn = true;
    const browser = new Browser();
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    await signIn(browser, '/ja/vote');
    expect(server.logoutScopes).toEqual(['global']);
  });

  it('an exchange that throws ends on the error screen and changes no session', async () => {
    server.exchangeBroken = true;
    const browser = new Browser();
    browser.put(session('before', nowSeconds() + 3000), 'host');
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    const response = await signIn(browser, '/ja/vote');
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(`${SITE}/ja/login/error?reason=exchange_failed`);
    expect(server.exchanged).toBe(1);
    expect(browser.hostSession()?.refresh_token).toBe('before');
  });

  it.each([204, 500])('a withdrawn account keeps no session copy (logout %s)', async (logoutStatus) => {
    server.withdrawn = true;
    server.logoutStatus = logoutStatus;
    const browser = new Browser();
    browser.put(session('old-shared', nowSeconds() - 900, { padding: 4000 }), 'shared');
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    const response = await signIn(browser, '/ja/vote');
    expect(new URL(response.headers.get('location')!).pathname).toBe('/ja/login');
    expect(browser.scopes(/auth-token(\.\d+)?$/)).toEqual([]);
  });

  it.each([
    ['/ja/vote', 'ja'], ['/vote', 'ko'], ['https://evil.example/ja', 'ko'],
  ])('a failed exchange (next=%s) goes to the login error screen of %s, not to a missing page', async (next, lang) => {
    const browser = new Browser();
    browser.put(session('old-host', nowSeconds() - 300, {}), 'host');
    if (next === '/vote') browser.putCookie('locale', 'ko', 'host');
    if (next.startsWith('https')) browser.putCookie('locale', 'ko', 'host');
    const response = await signIn(browser, next);
    const location = new URL(response.headers.get('location')!);
    expect(server.exchanged).toBe(0);
    expect(location.origin).toBe(SITE);
    expect(location.pathname).toBe(`/${lang}/login/error`);
    expect([...location.searchParams]).toEqual([['reason', 'exchange_failed']]);
  });

  it('the callback of a user who still has a valid session replaces it', async () => {
    server.current = 'old';
    const browser = new Browser();
    browser.put(session('old', nowSeconds() - 60, { padding: 4000 }), 'host');
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    await signIn(browser);
    expect(server.refreshed).toEqual([]);
    expect(browser.scopes()).toEqual([`${STORAGE_KEY}@host`]);
    expect(browser.hostSession()?.refresh_token).toBe('login-1');
  });

  it('a failed exchange leaves the cookies as they are', async () => {
    const browser = new Browser();
    browser.put(session('old-host', nowSeconds() + 3000, {}), 'host');
    const before = browser.header();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const response = await signIn(browser);
    expect(JSON.stringify(warn.mock.calls)).toContain('auth.callback.exchange.failed');
    warn.mockRestore();
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(browser.header()).toBe(before);
  });

  it.each([['www.picnic.fan:443', 'https://www.picnic.fan/ko/vote'], ['WWW.PICNIC.FAN', 'https://www.picnic.fan/ko/vote']])('a login on %s keeps its deep link', async (host, location) => {
    const browser = new Browser();
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    requestHeaders = new Headers({ host, cookie: browser.header() });
    const response = await GET(new Request(`${SITE}/api/auth/callback?code=oauth-code&next=%2Fko%2Fvote`, { headers: requestHeaders }));
    expect(response.headers.get('location')).toBe(location);
  });

  it('a preview on vercel.app keeps Secure', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://picnic-web-git-x.vercel.app');
    const browser = new Browser('https://picnic-web-git-x.vercel.app');
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    const response = await signIn(browser);
    expect(browser.hostSession()?.refresh_token).toBe('login-1');
    expect(response.headers.getSetCookie().find((line) => line.startsWith(`${STORAGE_KEY}=base64-`))).toMatch(/; Secure/i);
  });

  it('a withdrawn login keeps the verifier of a login in another tab', async () => {
    server.withdrawn = true;
    const browser = new Browser();
    const slot = `${STORAGE_KEY}-flow-otherflow1-code-verifier`;
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    browser.putCookie(slot, encoded('other'), 'host');
    browser.putCookie(`${STORAGE_KEY}-flows-code-verifier`, encoded(['otherflow1']), 'host');
    await signIn(browser);
    expect(browser.scopes()).toEqual([`${slot}@host`, `${STORAGE_KEY}-flows-code-verifier@host`].sort());
  });

  it('a login on another picnic.fan host returns to that host, where its session is', async () => {
    const browser = new Browser('https://preview.picnic.fan');
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    const response = await signIn(browser);
    expect(response.headers.get('location')).toBe('https://preview.picnic.fan/ko/vote');
    expect(browser.hostSession()?.refresh_token).toBe('login-1');
  });

  it.each(['attacker.example', 'evil.example/.picnic.fan', 'picnic.fan.evil.example', 'x@www.picnic.fan', ''])('a login with the Host header %s returns to the configured site', async (host) => {
    const browser = new Browser();
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    requestHeaders = new Headers({ ...(host ? { host } : {}), cookie: browser.header() });
    const response = await GET(new Request(`${SITE}/api/auth/callback?code=oauth-code&next=%2Fko%2Fvote`, { headers: requestHeaders }));
    expect(response.headers.get('location')).toBe(`${SITE}/ko/vote`);
  });

  it.each(['/\\localhost/x', '/\\localhost', '//localhost/x', '/\t/localhost/x', '/\\www.picnic.fan:444/x', 'https://localhost/x'])('next=%s never leaves the site', async (next) => {
    const browser = new Browser();
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    const response = await signIn(browser, next);
    expect(new URL(response.headers.get('location')!).origin).toBe(SITE);
  });

  it.each([
    ['', 'exchange_failed'], ['?error=access_denied&error_description=Secret', 'cancelled'], ['?error=user_cancelled_authorize', 'cancelled'], ['?error=server_error&error_description=Secret', 'exchange_failed'],
  ])('a callback without a code (%s) goes to the login error screen, reason %s, and changes no cookie', async (query, reason) => {
    requestHeaders = new Headers({ host: 'www.picnic.fan' });
    const response = await GET(new Request(`${SITE}/api/auth/callback${query}`));
    expect(response.headers.get('location')).toBe(`${SITE}/en/login/error?reason=${reason}`);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('an error beside a code that cannot be exchanged is a failure, not a cancellation', async () => {
    const browser = new Browser();
    requestHeaders = new Headers({ host: 'www.picnic.fan', cookie: browser.header() });
    const response = await GET(new Request(`${SITE}/api/auth/callback?code=oauth-code&error=access_denied`, { headers: requestHeaders }));
    expect(response.headers.get('location')).toBe(`${SITE}/en/login/error?reason=exchange_failed`);
  });
});
