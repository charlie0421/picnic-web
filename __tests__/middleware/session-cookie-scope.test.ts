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

  it('a revoked session is removed at both scopes, once, and the verifier stays', async () => {
    start(null);
    const browser = new Browser();
    browser.put(session('revoked-a', past() - 600, {}), 'shared');
    browser.put(session('revoked-b', past(), {}), 'host');
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    await visit(browser);
    expect(browser.scopes(/auth-token(\.\d+)?$/)).toEqual([]);
    expect(browser.scopes(/verifier/)).toEqual([`${VERIFIER_KEY}@host`]);

    const attempts = server.refreshed.length;
    await visit(browser);
    await visit(browser, '/ko/media');
    expect(server.refreshed).toHaveLength(attempts);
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
