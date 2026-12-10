// @vitest-environment node
/**
 * PICNIC-3353 화면 판정표(로그인한 요청).
 *
 * 화면 읽기(GET·HEAD)는 동의 화면으로 307, 그 밖의 메서드는 JSON 으로 답한다.
 * 조회 실패는 회원 화면만 동의 화면으로 보내고 공개 화면은 통과시킨다(D3).
 * 면제 경로와 화면이 아닌 경로(Supabase 프록시·정적 자산·Next 내부)는 판정하지 않는다.
 */
import { describe, expect, it } from 'vitest';
import type { AgreementGate } from '@/lib/required-agreement/server';
import {
  claimsFailureGate,
  decidePageGate,
  isDefinitelySignedOut,
  isPageGatePath,
  pageGateResponse,
  type PageGateDecision,
} from '@/lib/required-agreement/page-gate';

const decide = (gate: AgreementGate, method: string, pathname: string, search = '', lang = 'ko'): PageGateDecision =>
  decidePageGate({ gate, method, pathname, search, lang });

const PASS: PageGateDecision = { action: 'pass' };
const redirect = (location: string): PageGateDecision => ({ action: 'redirect', location });

describe('decidePageGate — 판정표', () => {
  it.each(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH'])('agreed 는 %s 를 통과시킨다', (method) => {
    expect(decide('agreed', method, '/ko/mypage')).toEqual(PASS);
    expect(decide('agreed', method, '/ko/vote/12')).toEqual(PASS);
  });

  describe('required', () => {
    it.each(['GET', 'HEAD', 'get'])('%s 는 경로와 쿼리를 returnTo 로 담아 동의 화면으로 보낸다', (method) => {
      expect(decide('required', method, '/ko/vote/12', '?tab=a')).toEqual(
        redirect('/ko/required-agreement?returnTo=%2Fko%2Fvote%2F12%3Ftab%3Da'),
      );
      expect(decide('required', method, '/ko/mypage/vote-history')).toEqual(
        redirect('/ko/required-agreement?returnTo=%2Fko%2Fmypage%2Fvote-history'),
      );
    });

    it('기본 화면이면 returnTo 를 생략한다', () => {
      expect(decide('required', 'GET', '/ko')).toEqual(redirect('/ko/required-agreement'));
      expect(decide('required', 'GET', '/', '', 'ja')).toEqual(redirect('/ja/required-agreement'));
    });

    it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])('%s 는 403 REQUIRED_AGREEMENT', (method) => {
      expect(decide('required', method, '/ko/mypage')).toEqual({ action: 'json', status: 403, code: 'REQUIRED_AGREEMENT' });
      expect(decide('required', method, '/ko/vote')).toEqual({ action: 'json', status: 403, code: 'REQUIRED_AGREEMENT' });
    });
  });

  describe('forbidden', () => {
    it.each(['GET', 'HEAD'])('%s 는 reason=inactive 로 동의 화면에 보낸다', (method) => {
      expect(decide('forbidden', method, '/ko/vote')).toEqual(redirect('/ko/required-agreement?reason=inactive'));
      expect(decide('forbidden', method, '/ko/mypage')).toEqual(redirect('/ko/required-agreement?reason=inactive'));
    });

    it('그 밖의 메서드는 403 ACCOUNT_INACTIVE', () => {
      expect(decide('forbidden', 'POST', '/ko/mypage')).toEqual({ action: 'json', status: 403, code: 'ACCOUNT_INACTIVE' });
    });
  });

  describe.each(['unavailable', 'session-expired'] as const)('%s', (gate) => {
    it.each(['GET', 'HEAD'])('회원 화면의 %s 는 reason=unavailable 로 동의 화면에 보낸다', (method) => {
      expect(decide(gate, method, '/ko/mypage', '?x=1')).toEqual(
        redirect('/ko/required-agreement?returnTo=%2Fko%2Fmypage%3Fx%3D1&reason=unavailable'),
      );
      expect(decide(gate, method, '/ads/shortform/player', '', 'ja')).toEqual(
        redirect('/ja/required-agreement?returnTo=%2Fads%2Fshortform%2Fplayer&reason=unavailable'),
      );
    });

    it.each(['GET', 'HEAD'])('공개 화면의 %s 는 통과시킨다', (method) => {
      expect(decide(gate, method, '/ko/vote')).toEqual(PASS);
      expect(decide(gate, method, '/ko')).toEqual(PASS);
      expect(decide(gate, method, '/')).toEqual(PASS);
    });

    it.each(['POST', 'DELETE'])('%s 는 503 REQUIRED_AGREEMENT_UNAVAILABLE', (method) => {
      expect(decide(gate, method, '/ko/vote')).toEqual({ action: 'json', status: 503, code: 'REQUIRED_AGREEMENT_UNAVAILABLE' });
      expect(decide(gate, method, '/ko/mypage')).toEqual({ action: 'json', status: 503, code: 'REQUIRED_AGREEMENT_UNAVAILABLE' });
    });
  });

  it('알 수 없는 판정 값은 조회 실패처럼 다룬다(통과시키지 않는다)', () => {
    const unknown = 'maybe' as unknown as AgreementGate;
    expect(decide(unknown, 'GET', '/ko/mypage')).toEqual(redirect('/ko/required-agreement?returnTo=%2Fko%2Fmypage&reason=unavailable'));
    expect(decide(unknown, 'POST', '/ko/vote')).toEqual({ action: 'json', status: 503, code: 'REQUIRED_AGREEMENT_UNAVAILABLE' });
  });

  it('지원하지 않는 언어 값은 기본 언어로 바꾼다', () => {
    expect(decide('required', 'GET', '/', '', '/evil.example')).toEqual(redirect('/en/required-agreement'));
  });
});

describe('면제 경로와 화면이 아닌 경로', () => {
  const EXEMPT = [
    '/ko/required-agreement',
    '/ko/required-agreement/',
    '/ko/terms',
    '/ko/terms/star-candy-refunds',
    '/ko/privacy',
    '/ko/login',
    '/ko/login/error',
    '/ko/review-login',
    '/ko/auth/auth-code-error',
    '/auth/callback/google',
    '/auth/loading',
    '/open-in-browser',
    '/ko/open-in-browser',
  ];
  // 화면이 아니다. 동의 화면 자체가 Supabase 프록시로 제출할 수 있으므로 막으면 동의할 수 없다.
  const NOT_PAGES = [
    '/supabase-proxy/rest/v1/rpc/submit_required_agreement',
    '/supabase-proxy',
    '/ko/supabase-proxy/rest/v1/rpc/get_required_agreement_status',
    '/zh-tw/supabase-proxy/auth/v1/user',
    '/_vercel/insights/script.js',
    '/_next/data/build/ko.json',
    '/api/vote/submit',
    '/api',
    '/favicon.ico',
    '/robots.txt',
    '/images/logo.png',
    '/locales/ko.json',
    '/ko/sitemap.xml',
    '/__nextjs_original-stack-frame',
  ];

  it.each([...EXEMPT, ...NOT_PAGES])('%s 는 판정 대상이 아니다', (pathname) => {
    expect(isPageGatePath(pathname)).toBe(false);
    for (const gate of ['required', 'forbidden', 'unavailable', 'session-expired'] as const) {
      for (const method of ['GET', 'POST']) {
        expect(decide(gate, method, pathname, '?a=1')).toEqual(PASS);
      }
    }
  });

  it.each([
    '/', '/ko', '/ko/vote', '/ko/vote/12', '/ko/mypage', '/mypage', '/ads/shortform/player', '/ko/termsx', '/ko/loginx',
    '/ko/supabase-proxyx', '/xx/supabase-proxy/x', '/ko/media', '/ko/faq',
  ])('%s 는 판정 대상이다', (pathname) => {
    expect(isPageGatePath(pathname)).toBe(true);
  });
});

describe('isDefinitelySignedOut — 허용 목록', () => {
  const apiError = (status: number, code?: string) => Object.assign(new Error('auth'), { name: 'AuthApiError', status, code });
  const SIGNED_OUT_CODES = [
    ['bad_jwt', 403],
    ['session_not_found', 403],
    ['session_expired', 403],
    ['refresh_token_not_found', 400],
    ['refresh_token_already_used', 400],
    ['user_not_found', 404],
    ['user_banned', 403],
  ] as const;

  it.each(SIGNED_OUT_CODES)('Auth 코드 %s 는 로그아웃이다', (code, status) => {
    expect(isDefinitelySignedOut(apiError(status, code))).toBe(true);
  });

  it.each([
    ['오류 없음', null],
    ['오류 없음(undefined)', undefined],
    ['AuthSessionMissingError', Object.assign(new Error('Auth session missing!'), { name: 'AuthSessionMissingError', status: 400 })],
    ['AuthSessionMissingError(상태 없음)', { name: 'AuthSessionMissingError' }],
    ['AuthInvalidJwtError', Object.assign(new Error('JWT has expired'), { name: 'AuthInvalidJwtError', status: 400, code: 'invalid_jwt' })],
  ])('%s 는 로그아웃이다', (_label, error) => {
    expect(isDefinitelySignedOut(error)).toBe(true);
  });

  it.each([
    // 다른 요청과 겹친 검증·갱신이다. 세션이 없어졌다는 근거가 아니다.
    ['409 conflict', apiError(409, 'conflict')],
    ['AuthRefreshDiscardedError(409, 코드 없음)', Object.assign(new Error('discarded'), { name: 'AuthRefreshDiscardedError', status: 409 })],
    ['코드 없는 400', apiError(400)],
    ['코드 없는 401', apiError(401)],
    ['코드 없는 403', apiError(403)],
    ['코드 없는 404', apiError(404)],
    ['코드 없는 422', apiError(422)],
    ['모르는 코드', apiError(400, 'validation_failed')],
    ['목록에 없는 새 코드', apiError(403, 'some_future_code')],
    ['문자열이 아닌 코드', Object.assign(new Error('x'), { name: 'AuthApiError', status: 403, code: 403 })],
    ['AuthRetryableFetchError', Object.assign(new Error('fetch failed'), { name: 'AuthRetryableFetchError', status: 0 })],
    ['AuthRetryableFetchError(목록 코드)', Object.assign(new Error('x'), { name: 'AuthRetryableFetchError', status: 400, code: 'bad_jwt' })],
    ['AuthUnknownError', Object.assign(new Error('Unexpected token <'), { name: 'AuthUnknownError' })],
    ['AuthUnknownError(목록 코드)', Object.assign(new Error('x'), { name: 'AuthUnknownError', status: 401, code: 'bad_jwt' })],
    ['429', apiError(429, 'over_request_rate_limit')],
    ['5xx', apiError(500, 'unexpected_failure')],
    ['객체가 아닌 값', 'boom'],
    ['숫자', 401],
  ])('%s 는 로그아웃의 근거가 아니다', (_label, error) => {
    expect(isDefinitelySignedOut(error)).toBe(false);
  });
});

describe('claimsFailureGate — 검증된 사용자가 없을 때', () => {
  const retryable = Object.assign(new Error('fetch failed'), { name: 'AuthRetryableFetchError', status: 0 });
  const apiError = (status: number, code?: string) => Object.assign(new Error('auth'), { name: 'AuthApiError', status, code });

  it.each([
    ['AuthRetryableFetchError', retryable],
    ['status 0', apiError(0)],
    ['status 408', apiError(408)],
    ['status 429', apiError(429)],
    ['status 500', apiError(500)],
    ['status 503', apiError(503)],
    // 4xx 라도 코드가 세션 없음을 말하지 않으면 모르는 것이다.
    ['409 conflict', apiError(409, 'conflict')],
    ['코드 없는 401', apiError(401)],
    ['코드 없는 403', apiError(403)],
    // 세션이 없다는 확실한 근거가 아니면 로그인 상태를 모르는 것이다.
    ['상태 없는 값', { name: 'Error' }],
    ['AuthUnknownError(상태 없음)', Object.assign(new Error('Unexpected token <'), { name: 'AuthUnknownError', status: undefined })],
    ['AuthUnknownError(4xx 상태)', Object.assign(new Error('bad'), { name: 'AuthUnknownError', status: 401 })],
    ['AuthRetryableFetchError(4xx 상태)', Object.assign(new Error('bad'), { name: 'AuthRetryableFetchError', status: 400 })],
    ['TypeError', new TypeError('crypto failed')],
    ['문자열 상태', Object.assign(new Error('x'), { status: '401' })],
    ['객체가 아닌 값', 'boom'],
  ])('세션 쿠키가 있고 세션 없음이 확실하지 않으면(%s) unavailable', (_label, error) => {
    expect(claimsFailureGate({ error, hasSessionCookie: true, pathname: '/ko/mypage' })).toBe('unavailable');
    expect(claimsFailureGate({ error, hasSessionCookie: true, pathname: '/ko/vote' })).toBe('unavailable');
  });

  it.each([
    ['AuthApiError 401', apiError(401)],
    ['AuthSessionMissingError', Object.assign(new Error('Auth session missing!'), { name: 'AuthSessionMissingError', status: 400 })],
    ['AuthInvalidJwtError', Object.assign(new Error('Invalid JWT structure'), { name: 'AuthInvalidJwtError', status: 400 })],
  ])('getClaims 가 던진 예외는(%s) 이름·상태와 관계없이 unavailable', (_label, error) => {
    expect(claimsFailureGate({ error, thrown: true, hasSessionCookie: true, pathname: '/ko/mypage' })).toBe('unavailable');
    expect(claimsFailureGate({ error, thrown: true, hasSessionCookie: true, pathname: '/ko/vote' })).toBe('unavailable');
  });

  it.each([
    ['세션 없음', Object.assign(new Error('Auth session missing!'), { name: 'AuthSessionMissingError', status: 400 })],
    ['세션 없음(상태 없음)', { name: 'AuthSessionMissingError' }],
    ['무효 토큰', apiError(403, 'bad_jwt')],
    ['끝난 세션', apiError(403, 'session_expired')],
    ['거절된 refresh token', apiError(400, 'refresh_token_not_found')],
    ['이미 쓴 refresh token', apiError(400, 'refresh_token_already_used')],
    ['없는 사용자', apiError(404, 'user_not_found')],
    ['정지된 사용자', apiError(400, 'user_banned')],
    ['만료 JWT', Object.assign(new Error('JWT has expired'), { name: 'AuthInvalidJwtError', status: 400 })],
    ['오류 없음', null],
    ['오류 없음(undefined)', undefined],
  ])('세션이 없거나 무효임이 확실하면(%s) 판정하지 않는다', (_label, error) => {
    expect(claimsFailureGate({ error, hasSessionCookie: true, pathname: '/ko/mypage' })).toBeNull();
    expect(claimsFailureGate({ error, hasSessionCookie: true, pathname: '/ko/vote' })).toBeNull();
  });

  it.each([
    ['일시 장애', retryable, false],
    ['상태 없는 값', { name: 'Error' }, false],
    ['던진 예외', new TypeError('crypto failed'), true],
  ])('세션 쿠키가 없으면(%s) 판정하지 않는다', (_label, error, thrown) => {
    expect(claimsFailureGate({ error, thrown, hasSessionCookie: false, pathname: '/ko/mypage' })).toBeNull();
  });

  it.each(['/ko/terms', '/ko/required-agreement', '/supabase-proxy/auth/v1/user', '/_next/data/x.json'])(
    '판정 대상이 아닌 경로 %s 는 판정하지 않는다',
    (pathname) => {
      expect(claimsFailureGate({ error: retryable, hasSessionCookie: true, pathname })).toBeNull();
    },
  );
});

describe('pageGateResponse', () => {
  const origin = 'https://www.picnic.fan/ko/vote/12?tab=a';

  it('pass 는 응답을 만들지 않는다', () => {
    expect(pageGateResponse(PASS, origin)).toBeNull();
  });

  it('redirect 는 같은 출처로 가는 307 이고 private, no-store 다', () => {
    const response = pageGateResponse(redirect('/ko/required-agreement?returnTo=%2Fko%2Fvote%2F12%3Ftab%3Da'), origin)!;
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get('location')!);
    expect(location.origin).toBe('https://www.picnic.fan');
    expect(`${location.pathname}${location.search}`).toBe('/ko/required-agreement?returnTo=%2Fko%2Fvote%2F12%3Ftab%3Da');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it.each([
    [403, 'REQUIRED_AGREEMENT'],
    [403, 'ACCOUNT_INACTIVE'],
    [401, 'UNAUTHORIZED'],
  ] as const)('json %i %s 는 { success: false, error, code } 이고 Location 이 없다', async (status, code) => {
    const response = pageGateResponse({ action: 'json', status, code }, origin)!;
    expect(response.status).toBe(status);
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('retry-after')).toBeNull();
    const body = await response.json();
    expect(body).toEqual({ success: false, error: expect.any(String), code });
    expect(body.error).not.toMatch(/[가-힣]/);
  });

  it('503 은 Retry-After: 5 와 retryable: true 를 싣는다', async () => {
    const response = pageGateResponse({ action: 'json', status: 503, code: 'REQUIRED_AGREEMENT_UNAVAILABLE' }, origin)!;
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('5');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      success: false,
      error: expect.any(String),
      code: 'REQUIRED_AGREEMENT_UNAVAILABLE',
      retryable: true,
    });
  });
});
