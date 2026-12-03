// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { AuthServer, Browser, encoded, nowSeconds, session, STORAGE_KEY, SUPABASE_URL, VERIFIER_KEY } from '../helpers/auth-session-fixture';

vi.mock('@/lib/supabase/social/service', () => ({ getSocialAuthService: () => ({ handleCallback: async () => ({ success: true }) }) }));
import { POST } from '@/app/api/auth/exchange-code/route';

let server: AuthServer;
const exchange = async (browser: Browser) => {
  const url = new URL('/api/auth/exchange-code', browser.origin);
  const response = await POST(new NextRequest(url, {
    method: 'POST', headers: { host: url.host, cookie: browser.header(), 'content-type': 'application/json' }, body: JSON.stringify({ code: 'oauth-code' }),
  }));
  browser.receive(response);
  return response;
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key');
  server = new AuthServer(null);
  vi.stubGlobal('fetch', vi.fn(server.fetch));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const twoOldCopies = () => {
  const browser = new Browser();
  browser.put(session('old-shared', nowSeconds() - 900, { padding: 7000 }), 'shared');
  browser.put(session('old-host', nowSeconds() - 300, { padding: 4000 }), 'host');
  browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
  return browser;
};

describe('POST /api/auth/exchange-code session cookie scope', () => {
  it.each([0, 4000])('leaves one host-only copy and does not refresh the old session, padding %s', async (padding) => {
    server.padding = padding;
    const browser = twoOldCopies();
    const response = await exchange(browser);
    expect(response.status).toBe(200);
    expect(server.refreshed).toEqual([]);
    expect(browser.scopes().every((scope) => scope.endsWith('@host'))).toBe(true);
    expect(browser.scopes(/verifier/)).toEqual([]);
    expect(browser.hostSession()?.refresh_token).toBe('login-1');
    expect(response.headers.getSetCookie().filter((line) => line.includes('=base64-')).every((line) => /; Secure/i.test(line))).toBe(true);
  });

  it.each([204, 500])('a withdrawn account keeps no session (logout %s)', async (logoutStatus) => {
    server.withdrawn = true;
    server.logoutStatus = logoutStatus;
    const browser = twoOldCopies();
    expect((await exchange(browser)).status).toBe(403);
    expect(browser.scopes(/auth-token(\.\d+)?$/)).toEqual([]);
  });

  it('a withdrawn login keeps the verifier of a login in another tab', async () => {
    server.withdrawn = true;
    const browser = twoOldCopies();
    const slot = `${STORAGE_KEY}-flow-otherflow1-code-verifier`;
    browser.putCookie(slot, encoded('other'), 'host');
    browser.putCookie(`${STORAGE_KEY}-flows-code-verifier`, encoded(['otherflow1']), 'host');
    await exchange(browser);
    expect(browser.scopes(/verifier/)).toEqual([`${slot}@host`, `${STORAGE_KEY}-flows-code-verifier@host`].sort());
  });

  it('a failed exchange writes no cookie', async () => {
    const browser = new Browser();
    browser.put(session('current', nowSeconds() + 3000), 'host');
    const response = await exchange(browser);
    expect(response.status).toBe(400);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(browser.scopes()).toEqual([`${STORAGE_KEY}@host`]);
  });
});
