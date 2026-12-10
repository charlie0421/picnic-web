// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';
import { AuthServer, Browser, encoded, nowSeconds, session, SITE, STORAGE_KEY, SUPABASE_URL, type FixtureAgreement } from '../helpers/auth-session-fixture';

// 실제 auth-js 로 만들 수 없는 getClaims 결과(던진 예외, 상태 없는 오류)만 바꾼다. 기본은 실제 클라이언트 그대로다.
const claims = vi.hoisted(() => ({ override: null as null | (() => Promise<unknown>) }));
vi.mock('@supabase/ssr', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@supabase/ssr')>();
  return {
    ...actual,
    createServerClient: ((...args: Parameters<typeof actual.createServerClient>) => {
      const client = actual.createServerClient(...args);
      if (claims.override) (client.auth as unknown as { getClaims: () => Promise<unknown> }).getClaims = claims.override;
      return client;
    }) as typeof actual.createServerClient,
  };
});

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
  claims.override = null;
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

  describe('the claims check fails', () => {
    /** /auth/v1/user(HS 토큰의 getClaims 검증)만 바꾸고 나머지는 가짜 서버로 보낸다. */
    const failUserCheck = (reply: () => Promise<Response>) => {
      const inner = server.fetch;
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes('/auth/v1/user')) return reply();
        return inner(input, init);
      }));
    };
    const networkDown = () => Promise.reject(new TypeError('fetch failed'));
    const authDown = async () => new Response(JSON.stringify({ message: 'down' }), { status: 503, headers: { 'content-type': 'application/json' } });
    const badJwt = async () =>
      new Response(JSON.stringify({ code: 'bad_jwt', message: 'invalid JWT' }), {
        status: 401,
        headers: { 'content-type': 'application/json', 'x-supabase-api-version': '2024-01-01' },
      });

    it('a transient fault on GET /ko/mypage goes to the agreement page with reason=unavailable', async () => {
      start('current', 'agreed');
      failUserCheck(networkDown);
      const response = await visit(signedIn(), '/ko/mypage?tab=a');
      expect(response.status).toBe(307);
      expect(locationOf(response)).toBe('/ko/required-agreement?returnTo=%2Fko%2Fmypage%3Ftab%3Da&reason=unavailable');
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(server.agreementTokens).toEqual([]);
    });

    it('a transient fault (HTTP 503) on HEAD /ko/mypage is redirected like GET', async () => {
      start('current', 'agreed');
      failUserCheck(authDown);
      const response = await visit(signedIn(), '/ko/mypage', { method: 'HEAD' });
      expect(response.status).toBe(307);
      expect(locationOf(response)).toBe('/ko/required-agreement?returnTo=%2Fko%2Fmypage&reason=unavailable');
      expect(server.agreementTokens).toEqual([]);
    });

    it('a transient fault on GET /ko/vote passes', async () => {
      start('current', 'agreed');
      failUserCheck(authDown);
      const response = await visit(signedIn(), '/ko/vote');
      expect(passed(response)).toBe(true);
      expect(server.agreementTokens).toEqual([]);
    });

    it('a transient fault on POST gets a retryable 503', async () => {
      start('current', 'agreed');
      failUserCheck(networkDown);
      const response = await visit(signedIn(), '/ko/vote', { method: 'POST' });
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('5');
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect((await response.json()).code).toBe('REQUIRED_AGREEMENT_UNAVAILABLE');
      expect(server.agreementTokens).toEqual([]);
    });

    it('a transient fault on an exempt path passes', async () => {
      start('current', 'agreed');
      failUserCheck(networkDown);
      const response = await visit(signedIn(), '/ko/terms');
      expect(passed(response)).toBe(true);
    });

    it('a signed-out GET /ko/mypage (no session cookie) is unchanged', async () => {
      start(null, 'required');
      failUserCheck(networkDown);
      const response = await visit(new Browser(), '/ko/mypage');
      expect(passed(response)).toBe(true);
      expect(server.agreementTokens).toEqual([]);
    });

    it('a non-transient claims error with a session cookie is unchanged', async () => {
      start('current', 'required');
      failUserCheck(badJwt);
      const browser = signedIn();
      const response = await visit(browser, '/ko/mypage');
      expect(passed(response)).toBe(true);
      expect(server.agreementTokens).toEqual([]);
      expect(browser.hostSession()?.refresh_token).toBe('current');
    });

    // 세션 없음·무효가 확실할 때만 로그인하지 않은 요청으로 통과시킨다. 그 밖은 모두 조회 실패다.
    const expectUnavailable = async (browser: () => Browser) => {
      const member = await visit(browser(), '/ko/mypage');
      expect(member.status).toBe(307);
      expect(locationOf(member)).toBe('/ko/required-agreement?returnTo=%2Fko%2Fmypage&reason=unavailable');
      expect(member.headers.get('cache-control')).toBe('private, no-store');
      expect(passed(await visit(browser(), '/ko/vote'))).toBe(true);
      const write = await visit(browser(), '/ko/vote', { method: 'POST' });
      expect(write.status).toBe(503);
      expect(write.headers.get('retry-after')).toBe('5');
      expect(server.agreementTokens).toEqual([]);
    };
    const expectSignedOut = async (browser: () => Browser) => {
      expect(passed(await visit(browser(), '/ko/mypage'))).toBe(true);
      expect(passed(await visit(browser(), '/ko/vote'))).toBe(true);
      expect(server.agreementTokens).toEqual([]);
    };

    it('AuthUnknownError (an unreadable Auth answer, no status) is unavailable', async () => {
      start('current', 'agreed');
      failUserCheck(async () => new Response('<html>bad gateway</html>', { status: 401, headers: { 'content-type': 'text/html' } }));
      await expectUnavailable(signedIn);
    });

    it('an error without a status is unavailable', async () => {
      start('current', 'agreed');
      claims.override = async () => ({ data: null, error: { name: 'Error', message: 'jwks answer is not a key set' } });
      await expectUnavailable(signedIn);
    });

    it('a thrown getClaims exception with a session cookie is unavailable', async () => {
      start('current', 'agreed');
      claims.override = async () => {
        throw new TypeError('crypto.subtle.importKey failed');
      };
      await expectUnavailable(signedIn);
    });

    // 돌려받았다면 로그아웃으로 볼 오류도 던져졌다면 조회 실패다. thrown 인자가 빠지면 이 경우가 통과로 바뀐다.
    it('a thrown error that would count as signed out if returned is still unavailable', async () => {
      start('current', 'agreed');
      claims.override = async () => {
        throw Object.assign(new Error('x'), { name: 'AuthSessionMissingError', status: 400 });
      };
      const member = await visit(signedIn(), '/ko/mypage');
      expect(member.status).toBe(307);
      expect(locationOf(member)).toBe('/ko/required-agreement?returnTo=%2Fko%2Fmypage&reason=unavailable');
      const write = await visit(signedIn(), '/ko/vote', { method: 'POST' });
      expect(write.status).toBe(503);
      expect(write.headers.get('retry-after')).toBe('5');
      expect((await write.json()).code).toBe('REQUIRED_AGREEMENT_UNAVAILABLE');
      expect(server.agreementTokens).toEqual([]);
    });

    it('a thrown getClaims exception without a session cookie passes as before', async () => {
      start(null, 'required');
      claims.override = async () => {
        throw new TypeError('crypto.subtle.importKey failed');
      };
      for (const [method, path] of [['GET', '/ko/mypage'], ['GET', '/ko/vote'], ['POST', '/ko/vote']]) {
        const response = await visit(new Browser(), path, { method });
        expect(passed(response)).toBe(true);
      }
      expect(server.agreementTokens).toEqual([]);
    });

    it('no error and no claims (a session cookie that holds no usable session) is signed out', async () => {
      start('current', 'agreed');
      const broken = () => {
        const browser = new Browser();
        browser.putCookie(STORAGE_KEY, encoded({ user: { id: 'x' } }), 'host');
        return browser;
      };
      await expectSignedOut(broken);
    });

    it('AuthSessionMissingError (session_not_found) is signed out', async () => {
      start('current', 'agreed');
      failUserCheck(async () =>
        new Response(JSON.stringify({ code: 'session_not_found', message: 'Session from session_id claim in JWT does not exist' }), {
          status: 403,
          headers: { 'content-type': 'application/json', 'x-supabase-api-version': '2024-01-01' },
        }),
      );
      await expectSignedOut(signedIn);
    });

    it('AuthInvalidJwtError (a malformed access token) is signed out', async () => {
      start('current', 'agreed');
      const malformed = () => {
        const browser = new Browser();
        browser.put({ ...session('current', future()), access_token: 'not-a-jwt' }, 'host');
        return browser;
      };
      await expectSignedOut(malformed);
    });

    // 4xx 라도 세션 없음을 말하는 Auth 코드가 아니면 모르는 것이다. 페이지가 같은 쿠키로 사용자를 다시 읽을 수 있다.
    it('a returned AuthApiError 409 conflict is unavailable', async () => {
      start('current', 'agreed');
      claims.override = async () => ({
        data: null,
        error: Object.assign(new Error('conflict'), { name: 'AuthApiError', status: 409, code: 'conflict' }),
      });
      await expectUnavailable(signedIn);
      const write = await visit(signedIn(), '/ko/vote', { method: 'POST' });
      expect((await write.json()).code).toBe('REQUIRED_AGREEMENT_UNAVAILABLE');
    });

    it('a 409 conflict answer from the Auth server (real SDK error) is unavailable', async () => {
      start('current', 'agreed');
      failUserCheck(async () =>
        new Response(JSON.stringify({ code: 'conflict', message: 'conflict' }), {
          status: 409,
          headers: { 'content-type': 'application/json', 'x-supabase-api-version': '2024-01-01' },
        }),
      );
      await expectUnavailable(signedIn);
    });

    it('a 4xx answer without an error code is unavailable', async () => {
      start('current', 'agreed');
      failUserCheck(async () =>
        new Response(JSON.stringify({ message: 'forbidden' }), {
          status: 403,
          headers: { 'content-type': 'application/json', 'x-supabase-api-version': '2024-01-01' },
        }),
      );
      await expectUnavailable(signedIn);
    });

    it('a returned refresh_token_not_found (HTTP 400) is signed out', async () => {
      start('current', 'agreed');
      claims.override = async () => ({
        data: null,
        error: Object.assign(new Error('Invalid Refresh Token'), { name: 'AuthApiError', status: 400, code: 'refresh_token_not_found' }),
      });
      await expectSignedOut(signedIn);
    });

    it('a rejected refresh token (HTTP 400) is signed out', async () => {
      start('revoked-elsewhere', 'agreed');
      await expectSignedOut(() => signedIn(past()));
      expect(server.refreshed.length).toBeGreaterThan(0);
    });
  });

  describe('the status read has a time limit', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** 상태 RPC 가 끝나지 않는다. 요청이 도착하면 statusSeen 이 풀린다. */
    const hangStatus = () => {
      const inner = server.fetch;
      let seen!: () => void;
      const statusSeen = new Promise<void>((resolve) => { seen = resolve; });
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes('/rpc/get_required_agreement_status')) {
          seen();
          return new Promise<Response>(() => {});
        }
        return inner(input, init);
      }));
      return statusSeen;
    };
    const settledFlag = (promise: Promise<unknown>) => {
      const state = { settled: false };
      promise.then(() => { state.settled = true; }, () => { state.settled = true; });
      return state;
    };

    it('GET /ko/mypage gets the reason=unavailable redirect once 2000 ms pass', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      start('current', 'agreed');
      const statusSeen = hangStatus();
      const pending = visit(signedIn(), '/ko/mypage');
      const state = settledFlag(pending);
      await statusSeen;
      await vi.advanceTimersByTimeAsync(1999);
      expect(state.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const response = await pending;
      expect(response.status).toBe(307);
      expect(locationOf(response)).toBe('/ko/required-agreement?returnTo=%2Fko%2Fmypage&reason=unavailable');
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    });

    it('GET /ko/vote passes once 2000 ms pass', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      start('current', 'agreed');
      const statusSeen = hangStatus();
      const pending = visit(signedIn(), '/ko/vote');
      const state = settledFlag(pending);
      await statusSeen;
      await vi.advanceTimersByTimeAsync(1999);
      expect(state.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(passed(await pending)).toBe(true);
    });

    it('the 2000 ms limit replaces the 5000 ms server default: no second timer is left behind', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      start('current', 'agreed');
      const statusSeen = hangStatus();
      const pending = visit(signedIn(), '/ko/mypage');
      await statusSeen;
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect((await pending).status).toBe(307);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('a read that answers in time decides as before and leaves no timer behind', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      start('current', 'required');
      const response = await visit(signedIn(), '/ko/vote/12');
      expect(response.status).toBe(307);
      expect(locationOf(response)).toBe('/ko/required-agreement?returnTo=%2Fko%2Fvote%2F12');
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('the withdrawn lookup fails while the status is required', () => {
    const failProfile = (reply: () => Promise<Response>) => {
      const inner = server.fetch;
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes('/rest/v1/user_profiles')) return reply();
        return inner(input, init);
      }));
    };
    const failures = [
      ['a network error', () => failProfile(() => Promise.reject(new TypeError('fetch failed')))],
      ['HTTP 500', () => { server.profileFails = true; }],
    ] as const;
    // postgrest-js 는 실패한 GET 을 1초·2초·4초 뒤 다시 보낸다. 가짜 시계로 기다림을 건너뛴다.
    const settle = async (pending: Promise<Response>) => {
      await vi.advanceTimersByTimeAsync(7000);
      return pending;
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each(failures)('%s: GET /ko/vote still goes to the agreement page', async (_label, fail) => {
      start('current', 'required');
      fail();
      const response = await settle(visit(signedIn(), '/ko/vote'));
      expect(response.status).toBe(307);
      expect(locationOf(response)).toBe('/ko/required-agreement?returnTo=%2Fko%2Fvote');
    });

    it.each(failures)('%s: POST /ko/vote still gets 403 REQUIRED_AGREEMENT', async (_label, fail) => {
      start('current', 'required');
      fail();
      const response = await settle(visit(signedIn(), '/ko/vote', { method: 'POST' }));
      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe('REQUIRED_AGREEMENT');
    });
  });

  it('an in-app browser goes to /open-in-browser before the agreement check', async () => {
    start('current', 'required');
    const response = await visit(signedIn(), '/ko/vote', {
      headers: { 'user-agent': 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 KAKAOTALK 10.0.0' },
    });
    expect(locationOf(response)).toBe('/open-in-browser?returnTo=%2Fko%2Fvote');
    expect(server.agreementTokens).toEqual([]);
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
