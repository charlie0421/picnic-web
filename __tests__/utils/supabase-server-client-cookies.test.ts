// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies';
import { AuthServer, Browser, encoded, nowSeconds, session, SUPABASE_URL, VERIFIER_KEY } from '../helpers/auth-session-fixture';

let requestHeaders: Headers;
const removed: string[] = [];
const written: string[] = [];
vi.mock('next/headers', () => ({
  headers: async () => requestHeaders,
  cookies: async () => {
    const read = new RequestCookies(requestHeaders);
    return { get: (name: string) => read.get(name), set: (name: string) => written.push(name), delete: (name: string) => removed.push(name) };
  },
}));
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), cache: (fn: unknown) => fn }));

import { createClient } from '@/utils/supabase-server-client';

let server: AuthServer;
beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', SUPABASE_URL);
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
  vi.stubGlobal('window', undefined);
  removed.length = 0;
  written.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
const open = (browser: Browser) => {
  requestHeaders = new Headers({ host: 'www.picnic.fan', cookie: browser.header() });
  vi.stubGlobal('fetch', vi.fn(server.fetch));
  return createClient();
};

describe('utils/supabase-server-client session cookies', () => {
  it.each([['stale', 'current'], ['current', 'stale']])('reads the current copy (%s first)', async (...order) => {
    server = new AuthServer('current');
    const browser = new Browser();
    for (const which of order) browser.put(session(which, nowSeconds() - (which === 'stale' ? 600 : 60)), which === 'stale' ? 'shared' : 'host');
    await (await open(browser)).auth.getSession();
    expect(server.refreshed).toEqual(['current']);
    expect(server.reused).toEqual([]);
    expect(written.length).toBeGreaterThan(0);
  });

  it('does not remove the verifier of a login in progress', async () => {
    server = new AuthServer(null);
    const browser = new Browser();
    browser.put(session('revoked', nowSeconds() - 60), 'host');
    browser.putCookie(VERIFIER_KEY, encoded('v'), 'host');
    await (await open(browser)).auth.getSession();
    expect(removed.length).toBeGreaterThan(0);
    expect(removed.join()).not.toContain('verifier');
  });
});
