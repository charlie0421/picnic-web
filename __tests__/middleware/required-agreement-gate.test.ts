// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';
import { AuthServer, Browser, nowSeconds, session, SITE, SUPABASE_URL, type FixtureAgreement } from '../helpers/auth-session-fixture';

/**
 * PICNIC-3353 미들웨어 화면 판정. 실제 @supabase/ssr·auth-js 로 middleware 를 돌리고
 * Supabase(Auth·PostgREST)만 가짜 fetch 로 바꾼다.
 *
 * 로그인한 요청에서만, 면제 경로가 아닐 때만 동의 상태 RPC 를 부른다. 탈퇴 판정이 먼저다.
 * 리디렉션과 JSON 응답은 이 요청에서 갱신한 세션 쿠키를 싣고 private, no-store 다.
 */
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36';
const future = () => nowSeconds() + 3600;
const past = () => nowSeconds() - 60;

let server: AuthServer;
const start = (current: string | null, agreement: FixtureAgreement = 'agreed') => {
  server = new AuthServer(current);
  server.agreement = agreement;
  vi.stubGlobal('fetch', vi.fn(server.fetch));
};
const signedIn = (expiresAt = future()) => {
  const browser = new Browser();
  browser.put(session('current', expiresAt), 'host');
  return browser;
};
const visit = async (browser: Browser, path: string, init: { method?: string; headers?: Record<string, string>; origin?: string } = {}) => {
  const url = new URL(path, init.origin ?? browser.origin);
  const response = await middleware(new NextRequest(url, {
    method: init.method ?? 'GET',
    headers: { host: url.host, 'user-agent': UA, cookie: browser.header(), ...init.headers },
  }));
  browser.receive(response);
  return response;
};
/** Location 을 경로+쿼리로 돌려준다. 출처가 사이트와 다르면 실패시킨다. */
const locationOf = (response: Response, origin = SITE): string | null => {
  const header = response.headers.get('location');
  if (!header) return null;
  const url = new URL(header);
  expect(url.origin).toBe(origin);
  return `${url.pathname}${url.search}`;
};
const passed = (response: Response) => response.headers.get('x-middleware-next') === '1' && response.headers.get('location') === null;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('middleware required-agreement gate', () => {
  it('a signed-out request to /ko/vote makes no status call', async () => {
    start(null, 'required');
    const response = await visit(new Browser(), '/ko/vote');
    expect(server.agreementTokens).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(passed(response)).toBe(true);
  });

  it('an agreed member passes /ko/mypage, and the status call uses the member token, not a service key', async () => {
    start('current', 'agreed');
    const browser = signedIn();
    const token = browser.hostSession()!.access_token;
    const response = await visit(browser, '/ko/mypage');
    expect(passed(response)).toBe(true);
    expect(server.agreementTokens).toEqual([token]);
    const call = vi.mocked(fetch).mock.calls.find(([input]) => String(input).includes('/rpc/get_required_agreement_status'))!;
    expect(new Headers(call[1]?.headers).get('apikey')).toBe('anon-key');
  });

  it('required: GET /ko/vote/12?tab=a goes to the agreement page with returnTo', async () => {
    start('current', 'required');
    const response = await visit(signedIn(), '/ko/vote/12?tab=a');
    expect(response.status).toBe(307);
    expect(locationOf(response)).toBe('/ko/required-agreement?returnTo=%2Fko%2Fvote%2F12%3Ftab%3Da');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('required: HEAD is redirected like GET', async () => {
    start('current', 'required');
    const response = await visit(signedIn(), '/ko/mypage', { method: 'HEAD' });
    expect(response.status).toBe(307);
    expect(locationOf(response)).toBe('/ko/required-agreement?returnTo=%2Fko%2Fmypage');
  });

  it.each([
    '/ko/terms', '/ko/terms/star-candy-refunds', '/ko/privacy', '/ko/login', '/ko/login/error', '/ko/review-login',
    '/ko/required-agreement', '/ko/required-agreement?returnTo=%2Fko%2Fmypage', '/auth/loading', '/auth/callback/google',
    '/open-in-browser',
  ])('required: exempt path %s passes without a status call', async (path) => {
    start('current', 'required');
    const browser = signedIn();
    const response = await visit(browser, path);
    expect(passed(response)).toBe(true);
    expect(server.agreementTokens).toEqual([]);
    expect(browser.hostSession()?.refresh_token).toBe('current');
  });

  it.each([
    ['POST', '/ko/supabase-proxy/rest/v1/rpc/submit_required_agreement'],
    ['POST', '/supabase-proxy/rest/v1/rpc/submit_required_agreement'],
    ['GET', '/ko/supabase-proxy/rest/v1/rpc/get_required_agreement_status'],
    ['GET', '/_vercel/insights/script.js'],
  ])('required: %s %s is not a page and passes without a status call', async (method, path) => {
    start('current', 'required');
    const response = await visit(signedIn(), path, { method });
    expect(passed(response)).toBe(true);
    expect(server.agreementTokens).toEqual([]);
  });

  it('required: POST /ko/mypage gets 403 JSON and no Location', async () => {
    start('current', 'required');
    const response = await visit(signedIn(), '/ko/mypage', { method: 'POST' });
    expect(response.status).toBe(403);
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('x-middleware-next')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ success: false, error: expect.any(String), code: 'REQUIRED_AGREEMENT' });
  });

  it.each(['unavailable', 'session-expired'] as const)('%s: /ko/mypage goes to the agreement page with reason=unavailable', async (agreement) => {
    start('current', agreement);
    const response = await visit(signedIn(), '/ko/mypage');
    expect(response.status).toBe(307);
    expect(locationOf(response)).toBe('/ko/required-agreement?returnTo=%2Fko%2Fmypage&reason=unavailable');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it.each(['unavailable', 'session-expired'] as const)('%s: the public page /ko/vote passes', async (agreement) => {
    start('current', agreement);
    const response = await visit(signedIn(), '/ko/vote');
    expect(passed(response)).toBe(true);
    expect(server.agreementTokens).toHaveLength(1);
  });

  it('unavailable: POST gets a retryable 503', async () => {
    start('current', 'unavailable');
    const response = await visit(signedIn(), '/ko/vote', { method: 'POST' });
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('5');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ success: false, error: expect.any(String), code: 'REQUIRED_AGREEMENT_UNAVAILABLE', retryable: true });
  });

  it('forbidden: /ko/vote goes to the agreement page with reason=inactive', async () => {
    start('current', 'forbidden');
    const response = await visit(signedIn(), '/ko/vote');
    expect(response.status).toBe(307);
    expect(locationOf(response)).toBe('/ko/required-agreement?reason=inactive');
  });

  it('forbidden: POST gets 403 ACCOUNT_INACTIVE', async () => {
    start('current', 'forbidden');
    const response = await visit(signedIn(), '/ko/mypage', { method: 'PUT' });
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe('ACCOUNT_INACTIVE');
  });

  it('a withdrawn account that has not agreed still gets the withdrawn redirect and is signed out', async () => {
    start('current', 'required');
    server.withdrawn = true;
    const browser = signedIn();
    const response = await visit(browser, '/ko/vote');
    expect(locationOf(response)).toBe('/ko/login?error=withdrawn');
    expect(browser.scopes()).toEqual([]);
  });

  it('sends the status call and the withdrawn lookup together', async () => {
    start('current', 'agreed');
    const inner = server.fetch;
    const order: string[] = [];
    let statusSeen!: () => void;
    const statusArrived = new Promise<void>((resolve) => { statusSeen = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('/rpc/get_required_agreement_status')) {
        order.push('status');
        statusSeen();
      }
      if (url.includes('/rest/v1/user_profiles')) {
        order.push('profile');
        // 상태 요청이 먼저 끝나기를 기다리는 순차 코드라면 여기서 멈춘다. 시간 제한으로 실패를 드러낸다.
        const waited = await Promise.race([statusArrived.then(() => 'together'), new Promise((resolve) => setTimeout(() => resolve('sequential'), 500))]);
        order.push(String(waited));
      }
      return inner(input, init);
    }));
    const response = await visit(signedIn(), '/ko/mypage');
    expect(passed(response)).toBe(true);
    expect(order).toContain('together');
    expect(order).not.toContain('sequential');
  });

  it('the redirect carries the session cookies refreshed during this request', async () => {
    start('current', 'required');
    const browser = signedIn(past());
    const response = await visit(browser, '/ko/vote/12');
    expect(server.refreshed).toEqual(['current']);
    expect(response.status).toBe(307);
    expect(locationOf(response)).toBe('/ko/required-agreement?returnTo=%2Fko%2Fvote%2F12');
    expect(response.headers.getSetCookie().length).toBeGreaterThan(0);
    expect(browser.hostSession()?.refresh_token).toBe('rotated-1');
    expect(server.agreementTokens).toEqual([browser.hostSession()!.access_token]);
  });

  it('the JSON answer also carries the refreshed session cookies', async () => {
    start('current', 'required');
    const browser = signedIn(past());
    const response = await visit(browser, '/ko/mypage', { method: 'POST' });
    expect(response.status).toBe(403);
    expect(browser.hostSession()?.refresh_token).toBe('rotated-1');
  });

  it('uses the path language, and the cookie language when the path has none', async () => {
    start('current', 'required');
    expect(locationOf(await visit(signedIn(), '/ja/vote'))).toBe('/ja/required-agreement?returnTo=%2Fja%2Fvote');

    const withCookie = signedIn();
    withCookie.putCookie('locale', 'th', 'host');
    expect(locationOf(await visit(withCookie, '/'))).toBe('/th/required-agreement');
    expect(locationOf(await visit(withCookie, '/ads/shortform/player'))).toBe('/th/required-agreement?returnTo=%2Fads%2Fshortform%2Fplayer');

    const badCookie = signedIn();
    badCookie.putCookie('locale', 'xx', 'host');
    expect(locationOf(await visit(badCookie, '/'))).toBe('/en/required-agreement');
  });

  it.each(['/ko/charts', '/ko/charts/artists', '/images/logo.png'])('the chart host request %s makes no status call', async (path) => {
    start('current', 'required');
    const response = await visit(signedIn(), path, { origin: 'https://chart.picnic.fan' });
    expect(server.agreementTokens).toEqual([]);
    expect(response.headers.get('location')).toBeNull();
  });

  it.each(['/auth/callback/google?code=oauth-code', '/auth/callback?code=oauth-code'])('the OAuth code callback %s makes no status call and passes untouched', async (path) => {
    start('current', 'required');
    const response = await visit(signedIn(), path);
    expect(server.agreementTokens).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(passed(response)).toBe(true);
    expect(response.headers.getSetCookie()).toEqual([]);
  });
});
