// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/auth/logout/route';
import { AuthServer, Browser, encoded, nowSeconds, session, SUPABASE_URL, VERIFIER_KEY } from '../helpers/auth-session-fixture';

let server: AuthServer;
const logout = async (browser: Browser) => {
  const url = new URL('/api/auth/logout', browser.origin);
  const response = await POST(new NextRequest(url, {
    method: 'POST',
    headers: { host: url.host, cookie: browser.header(), 'sec-fetch-site': 'same-origin', accept: 'application/json' },
  }));
  browser.receive(response);
  return response;
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key');
  server = new AuthServer('current');
  vi.stubGlobal('fetch', vi.fn(server.fetch));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('POST /api/auth/logout', () => {
  it.each([0, 4000])('removes both copies without Clear-Site-Data, padding %s', async (padding) => {
    const browser = new Browser();
    browser.put(session('stale', nowSeconds() - 600, { padding: 7000 }), 'shared');
    browser.put(session('current', nowSeconds() + 3600, { padding }), 'host');
    browser.putCookie(VERIFIER_KEY, encoded('v'), 'shared');
    browser.putCookie('locale', 'ko', 'host');
    const response = await logout(browser);
    expect(response.status).toBe(200);
    expect(browser.scopes()).toEqual([]);
    expect(browser.header()).toContain('locale=ko');
  });

  it.each([['stale', 'current'], ['current', 'stale']])('ends the session in use, not the old copy (%s first)', async (...order) => {
    const browser = new Browser();
    for (const which of order) {
      browser.put(session(which, nowSeconds() + (which === 'stale' ? -600 : 3600)), which === 'stale' ? 'shared' : 'host');
    }
    await logout(browser);
    const call = vi.mocked(fetch).mock.calls.find(([input]) => String(input).includes('/auth/v1/logout'));
    const token = new Headers(call?.[1]?.headers).get('authorization');
    expect(token).toBe(`Bearer ${session('current', browserExpiry(token!)).access_token}`);
    expect(browserExpiry(token!)).toBeGreaterThan(nowSeconds());
    expect(server.refreshed).toEqual([]);
  });

  it('clears localhost cookies host-only', async () => {
    const browser = new Browser('http://localhost:3000');
    browser.put(session('current', nowSeconds() + 3600), 'host');
    const response = await logout(browser);
    expect(browser.scopes()).toEqual([]);
    expect(response.headers.getSetCookie().join('\n')).not.toContain('picnic.fan');
  });
});

function browserExpiry(authorization: string): number {
  return JSON.parse(Buffer.from(authorization.split('.')[1], 'base64url').toString('utf8')).exp;
}
