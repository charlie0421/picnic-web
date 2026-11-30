// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies';
import { createBrowserClient, createServerClient } from '@supabase/ssr';
import { AuthServer, Browser, encoded, nowSeconds, session, SITE, SUPABASE_URL, VERIFIER_KEY } from '../helpers/auth-session-fixture';

let requestHeaders: Headers;
vi.mock('next/headers', () => ({ cookies: async () => new RequestCookies(requestHeaders), headers: async () => requestHeaders }));

import { middleware } from '@/middleware';
import { GET } from '@/app/api/auth/callback/route';
import { createBrowserSessionCookies } from '@/lib/supabase/browser-session-cookies';
import { createSessionCookieStore } from '@/lib/supabase/session-cookies';

/**
 * 늦게 도착한 갱신 응답은 그사이 다른 계정으로 마친 로그인을 덮는다(나중에 쓴 것이 남는다). 쿠키 하나를 여러 응답이 쓰는 한
 * 막을 수 없다. 이전 코드에서는 두 범위에 하나씩 남아 서버와 브라우저가 서로 다른 계정으로 움직였다. 이제는 모두가 같은 계정이다.
 */
const A = '00000000-0000-0000-0000-0000000000aa';
const B = '00000000-0000-0000-0000-0000000000bb';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36';
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'x-supabase-api-version': '2024-01-01' } });
const subject = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).sub;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

for (const padding of [0, 4000]) for (const start of ['shared', 'host'] as const) for (const order of ['login first', 'refresh first'] as const) {
  it(`every reader sees one account when a refresh and a login as another account overlap: ${order}, ${start}, padding ${padding}`, async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', SITE);
    const server = new AuthServer('a');
    const profilesOf: string[] = [];
    let hold = true;
    let release!: () => void;
    let arrive!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const arrived = new Promise<void>((resolve) => { arrive = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('grant_type=refresh_token')) return json(session('a-rotated', nowSeconds() + 3600, { userId: A, padding }));
      if (url.includes('grant_type=pkce')) return json(session('b-login', nowSeconds() + 3601, { userId: B, padding }));
      const token = (new Headers(init?.headers).get('authorization') ?? '').slice(7);
      if (url.includes('/rest/v1/user_profiles') && token.split('.').length === 3) {
        profilesOf.push(subject(token));
        if (hold) {
          hold = false;
          arrive();
          await released;
        }
      }
      return server.fetch(input, init);
    }));
    const browser = new Browser();
    browser.put(session('a', nowSeconds() - 60, { userId: A, padding }), start);
    const visit = (header: string) => middleware(new NextRequest(new URL('/ko/vote', SITE), { headers: { host: 'www.picnic.fan', 'user-agent': UA, cookie: header } }));
    const prefetch = visit(browser.header());
    await arrived;
    browser.putCookie(VERIFIER_KEY, encoded('pkce-verifier-value'), 'host');
    requestHeaders = new Headers({ host: 'www.picnic.fan', cookie: browser.header() });
    const login = await GET(new Request(`${SITE}/api/auth/callback?code=oauth-code&next=/ko/vote`, { headers: requestHeaders }));
    release();
    for (const response of order === 'login first' ? [login, await prefetch] : [await prefetch, login]) browser.receive(response);

    profilesOf.length = 0;
    await visit(browser.header());
    const store = createSessionCookieStore(browser.header(), 'www.picnic.fan');
    const onServer = await createServerClient(SUPABASE_URL, 'anon-key', { cookies: { getAll: store.cookies.getAll, setAll: () => {} } }).auth.getSession();
    const page = createBrowserSessionCookies({ cookie: browser.header() } as Document, { hostname: 'www.picnic.fan', protocol: 'https:' } as Location);
    const inBrowser = await createBrowserClient(SUPABASE_URL, 'anon-key', { isSingleton: false, auth: { autoRefreshToken: false, detectSessionInUrl: false }, cookies: { getAll: page.getAll, setAll: () => {} } }).auth.getSession();
    const expected = order === 'login first' ? A : B;
    expect([profilesOf, onServer.data.session?.user.id, inBrowser.data.session?.user.id]).toEqual([[expected], expected, expected]);
    expect(browser.scopes().every((scope) => scope.endsWith('@host'))).toBe(true);
  });
}
