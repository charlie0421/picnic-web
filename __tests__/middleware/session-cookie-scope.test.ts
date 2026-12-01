// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';
import { AuthServer, Browser, encoded, nowSeconds, session, SITE, STORAGE_KEY, SUPABASE_URL, VERIFIER_KEY } from '../helpers/auth-session-fixture';

/**
 * 같은 이름의 로그인 쿠키가 두 범위(호스트 전용, `.picnic.fan`)에 함께 있어도 refresh token 을 한 번만 쓴다.
 * 실제 @supabase/ssr·auth-js 로 middleware 를 돌리고, 응답의 Set-Cookie 를 실제 쿠키 저장소에 넣어 확인한다.
 */
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36';
const past = () => nowSeconds() - 60;
const future = () => nowSeconds() + 3600;

let server: AuthServer;
const visit = async (browser: Browser, path = '/ko/vote', headers: Record<string, string> = {}) => {
  const url = new URL(path, browser.origin);
  const response = await middleware(new NextRequest(url, { headers: { host: url.host, 'user-agent': UA, cookie: browser.header(), ...headers } }));
  browser.receive(response);
  return response;
};
const start = (current: string | null) => {
  server = new AuthServer(current);
  vi.stubGlobal('fetch', vi.fn(server.fetch));
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('middleware with two copies of the session cookie', () => {
  for (const padding of [0, 4000]) {
    for (const [label, scopes] of [
      ['the host-only copy is current', ['shared', 'host']],
      ['the shared copy is current', ['host', 'shared']],
    ] as const) {
      for (const order of ['stale first', 'current first'] as const) {
        it(`refreshes with the current token only: ${label}, ${order}, padding ${padding}`, async () => {
          start('current');
          server.padding = padding;
          const browser = new Browser();
          const stale = () => browser.put(session('stale', past() - 600, { padding }), scopes[0]);
          const current = () => browser.put(session('current', past(), { padding }), scopes[1]);
          if (order === 'stale first') { stale(); current(); } else { current(); stale(); }

          await visit(browser);

          expect(server.reused).toEqual([]);
          expect(server.refreshed).toEqual(['current']);
          expect(browser.scopes().every((scope) => scope.endsWith('@host'))).toBe(true);
          expect(browser.hostSession()?.refresh_token).toBe('rotated-1');
        });
      }
    }
  }

  it('moves a shared-only session to host-only on refresh without losing a chunk', async () => {
    start('current');
    server.padding = 4000;
    const browser = new Browser();
    browser.put(session('current', past(), { padding: 4000 }), 'shared');
    await visit(browser);
    expect(browser.scopes()).toEqual([`${STORAGE_KEY}.0@host`, `${STORAGE_KEY}.1@host`]);
    expect(browser.hostSession()?.refresh_token).toBe('rotated-1');
  });

  it('removes the chunks of a longer old session', async () => {
    start('current');
    const browser = new Browser();
    browser.put(session('current', past(), { padding: 7000 }), 'shared');
    browser.put(session('stale', past() - 600, { padding: 4000 }), 'host');
    await visit(browser);
    expect(server.reused).toEqual([]);
    expect(browser.scopes()).toEqual([`${STORAGE_KEY}@host`]);
  });

  it('does not write a cookie when the current session needs no refresh', async () => {
    start('current');
    const browser = new Browser();
    browser.put(session('stale', past(), {}), 'shared');
    browser.put(session('current', future(), {}), 'host');
    const before = browser.scopes();
    const response = await visit(browser);
    expect(server.refreshed).toEqual([]);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(browser.scopes()).toEqual(before);
  });

  it('forwards only the chosen copy to the page', async () => {
    start('current');
    const browser = new Browser();
    browser.put(session('current', future(), {}), 'host');
    browser.put(session('stale', past(), {}), 'shared');
    browser.putCookie('locale', 'ko', 'host');
    const response = await visit(browser);
    const forwarded = response.headers.get('x-middleware-request-cookie')!;
    expect(forwarded.match(new RegExp(`${STORAGE_KEY}=`, 'g'))).toHaveLength(1);
    expect(forwarded).toContain(encoded(browser.hostSession()));
    expect(forwarded).toContain('locale=ko');
  });

  it('a revoked session is left to the browser: a late response cannot delete the login of another tab', async () => {
    start(null);
    const browser = new Browser();
    browser.put(session('revoked-a', past() - 600, {}), 'shared');
    browser.put(session('revoked-b', past(), {}), 'host');
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    const before = browser.scopes();
    const response = await visit(browser);
    expect(server.refreshed).toEqual(['revoked-b']);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(browser.scopes()).toEqual(before);

    // 응답이 늦게 도착하는 동안 다른 탭이 로그인한다
    const late = await middleware(new NextRequest(`${SITE}/ko/media`, { headers: { host: 'www.picnic.fan', 'user-agent': UA, cookie: browser.header(), 'next-router-prefetch': '1' } }));
    browser.put(session('new-login', future(), {}), 'host');
    browser.receive(late);
    expect(browser.hostSession()?.refresh_token).toBe('new-login');
  });

  it.each(['/ko/login', '/ko/login?error=auth_exchange_failed', '/ko/login/error?reason=exchange_failed'])('a withdrawn account that reaches %s is signed out there', async (path) => {
    start('current');
    server.withdrawn = true;
    const browser = new Browser();
    browser.put(session('current', future(), { padding: 4000 }), 'shared');
    const response = await visit(browser, path);
    expect(response.headers.get('location')).toBeNull();
    expect(browser.scopes()).toEqual([]);
  });

  it.each(['/auth/callback/google', '/auth/callback/google?error=access_denied'])('a withdrawn account that returns to %s without a code is signed out', async (path) => {
    start('current');
    server.withdrawn = true;
    const browser = new Browser();
    browser.put(session('current', future(), {}), 'host');
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    const response = await visit(browser, path);
    expect(new URL(response.headers.get('location')!).pathname).toMatch(/\/login$/);
    expect(browser.scopes(/auth-token(\.\d+)?$/)).toEqual([]);
    expect(browser.scopes(/verifier/)).toEqual([`${VERIFIER_KEY}@host`]);
  });

  it('an ordinary account on the login page stays signed in', async () => {
    start('current');
    const browser = new Browser();
    browser.put(session('current', future(), {}), 'host');
    await visit(browser, '/ko/login');
    expect(browser.hostSession()?.refresh_token).toBe('current');
  });

  it('writes Secure cookies on https', async () => {
    start('current');
    const browser = new Browser();
    browser.put(session('current', past(), {}), 'shared');
    const response = await visit(browser);
    expect(response.headers.getSetCookie().find((line) => line.startsWith(`${STORAGE_KEY}=base64-`))).toMatch(/; Secure/i);
  });

  it('a withdrawn account is signed out at both scopes', async () => {
    start('current');
    server.withdrawn = true;
    const browser = new Browser();
    browser.put(session('stale', past(), {}), 'shared');
    browser.put(session('current', future(), {}), 'host');
    const response = await visit(browser);
    expect(new URL(response.headers.get('location')!).pathname).toBe('/ko/login');
    expect(browser.scopes()).toEqual([]);
  });

  it.each(['http://localhost:3000', 'https://picnic-web-git-branch.vercel.app'])('on %s it writes host-only and expires nothing', async (origin) => {
    start('current');
    const browser = new Browser(origin);
    browser.put(session('current', past(), {}), 'host');
    const response = await visit(browser);
    expect(browser.hostSession()?.refresh_token).toBe('rotated-1');
    expect(response.headers.getSetCookie().join('\n')).not.toMatch(/domain=/i);
  });

  it('a visitor without a session makes no auth call and gets no cookie', async () => {
    start(null);
    const browser = new Browser();
    browser.putCookie('locale', 'ko', 'host');
    const response = await visit(browser);
    expect(fetch).not.toHaveBeenCalled();
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(SITE).toBe(browser.origin);
  });
});
