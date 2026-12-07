/**
 * 필수 약관 동의 화면 판정 (PICNIC-3353). 미들웨어가 로그인한 요청에 쓴다.
 *
 * 화면 읽기(GET·HEAD)는 동의 화면으로 307, 그 밖의 메서드는 JSON 으로 답한다(쓰기를 다른 곳에서
 * 다시 실행시키지 않는다). 조회 실패는 회원 화면만 막고 공개 화면은 통과시킨다(D3).
 *
 * 미들웨어(Edge)가 임포트하므로 next/headers 와 서버 세션 모듈을 쓰지 않는다.
 */
import { NextResponse } from 'next/server';
import { SUPPORTED_LANGUAGES } from '@/config/settings';
import { STATIC_ASSET_PATH } from '@/lib/i18n/locale-routing';
import { agreementPagePath, agreementPathKind } from './contract';
import type { AgreementGate } from './server';

export type PageGateDecision =
  | { action: 'pass' }
  | { action: 'redirect'; location: string }
  | {
      action: 'json';
      status: 401 | 403 | 503;
      code: 'UNAUTHORIZED' | 'REQUIRED_AGREEMENT' | 'ACCOUNT_INACTIVE' | 'REQUIRED_AGREEMENT_UNAVAILABLE';
    };

const LANGUAGE_ALTERNATIVES = SUPPORTED_LANGUAGES.map((lang) => lang.replace(/[-]/g, '\\-')).join('|');

// 화면이 아닌 경로. Supabase 프록시는 동의 화면이 제출에 쓸 수 있어 막으면 동의할 수 없다.
// 프록시 뒤의 요청은 Supabase 서버의 몫이다. /_vercel 은 분석 스크립트, /__nextjs 는 개발 서버 내부 경로다.
const NON_PAGE_PATH = new RegExp(
  `^/(?:api(?:/|$)|_next/|_vercel/|__nextjs|(?:(?:${LANGUAGE_ALTERNATIVES})/)?supabase-proxy(?:/|$))`,
);

/** 화면 판정 대상인지. 아니면 상태 RPC 를 부르지 않는다. */
export function isPageGatePath(pathname: string): boolean {
  if (typeof pathname !== 'string') return false;
  if (STATIC_ASSET_PATH.test(pathname) || NON_PAGE_PATH.test(pathname)) return false;
  return agreementPathKind(pathname) !== 'exempt';
}

// 이 세션·사용자가 없어졌거나 토큰이 무효라고 Auth 서버가 말하는 코드만 둔다.
// session_not_found 는 auth-js 가 AuthSessionMissingError 로 바꿔 여기 오지 않지만, 같은 뜻이라 남긴다.
const SIGNED_OUT_AUTH_CODES: ReadonlySet<string> = new Set([
  'bad_jwt',
  'session_not_found',
  'session_expired',
  'refresh_token_not_found',
  'refresh_token_already_used',
  'user_not_found',
  'user_banned',
]);

/**
 * getClaims 가 던지지 않고 돌려준 오류가 세션 없음·무효의 확실한 근거인지. 허용 목록으로 판정한다.
 * 오류 없음, AuthSessionMissingError·AuthInvalidJwtError, SIGNED_OUT_AUTH_CODES 의 코드만 그렇다.
 * 상태 코드로 판정하지 않는다. 409 conflict(겹친 검증·갱신)처럼 4xx 라도 같은 쿠키로 다시 읽으면
 * 사용자가 나올 수 있다. 그 밖(코드 없는 4xx, 모르는 코드, AuthUnknownError, AuthRetryableFetchError)은 모르는 것이다.
 */
export function isDefinitelySignedOut(error: unknown): boolean {
  if (error === null || error === undefined) return true;
  if (typeof error !== 'object') return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  // 이름이 장애를 말하면 코드와 관계없이 모르는 것이다.
  if (name === 'AuthRetryableFetchError' || name === 'AuthUnknownError') return false;
  if (name === 'AuthSessionMissingError' || name === 'AuthInvalidJwtError') return true;
  return typeof code === 'string' && SIGNED_OUT_AUTH_CODES.has(code);
}

/**
 * 검증된 사용자가 없을 때의 판정 값. 세션 쿠키가 있는데 세션 없음이 확실하지 않으면 로그인 상태를 모르는 것이다.
 * 이때 통과시키면 회원 화면이 서버에서 다시 사용자를 읽어 동의 확인 없이 그린다(D3). null 이면 지금처럼 통과다.
 * thrown: getClaims 가 예외를 던졌다. 이름·상태와 관계없이 모르는 것으로 본다.
 */
export function claimsFailureGate(input: {
  error: unknown;
  thrown?: boolean;
  hasSessionCookie: boolean;
  pathname: string;
}): AgreementGate | null {
  if (!input.hasSessionCookie || !isPageGatePath(input.pathname)) return null;
  if (!input.thrown && isDefinitelySignedOut(input.error)) return null;
  return 'unavailable';
}

const pass: PageGateDecision = { action: 'pass' };
const redirect = (location: string): PageGateDecision => ({ action: 'redirect', location });

export function decidePageGate(input: {
  gate: AgreementGate;
  method: string;
  pathname: string;
  search: string;
  lang: string;
}): PageGateDecision {
  const { gate, pathname, lang } = input;
  if (!isPageGatePath(pathname) || gate === 'agreed') return pass;

  const method = (input.method || '').toUpperCase();
  const isRead = method === 'GET' || method === 'HEAD';
  const search = input.search && !input.search.startsWith('?') ? `?${input.search}` : input.search || '';
  const returnTo = `${pathname}${search}`;

  switch (gate) {
    case 'required':
      return isRead ? redirect(agreementPagePath(lang, returnTo)) : { action: 'json', status: 403, code: 'REQUIRED_AGREEMENT' };
    case 'forbidden':
      // 비활성 계정은 동의를 제출할 수 없고 로그아웃만 한다(D5). 돌아갈 곳을 싣지 않는다.
      return isRead
        ? redirect(agreementPagePath(lang, null, 'inactive'))
        : { action: 'json', status: 403, code: 'ACCOUNT_INACTIVE' };
    case 'unavailable':
    case 'session-expired':
    default:
      // 알 수 없는 값도 조회 실패로 다룬다. 회원 화면은 서버가 회원 정보를 응답에 싣는다(D3).
      if (!isRead) return { action: 'json', status: 503, code: 'REQUIRED_AGREEMENT_UNAVAILABLE' };
      return agreementPathKind(pathname) === 'member'
        ? redirect(agreementPagePath(lang, returnTo, 'unavailable'))
        : pass;
  }
}

// 사용자별 판정이다. 공유 캐시에 남기지 않는다.
const CACHE_CONTROL = 'private, no-store';

// 화면 문구는 브라우저가 code 로 고른다(12개 언어). 여기 error 는 개발자용 설명이다(server.ts 와 같다).
const MESSAGES = {
  REQUIRED_AGREEMENT: 'You must agree to the Terms of Service and the Privacy Policy to continue.',
  ACCOUNT_INACTIVE: 'This account cannot use the service.',
  UNAUTHORIZED: 'Authentication required.',
  REQUIRED_AGREEMENT_UNAVAILABLE: 'Could not check the agreement status. Please try again later.',
} as const;

/** 판정을 응답으로 바꾼다. pass 는 null. 호출자가 세션 쿠키를 싣는다(sessionCookies.applyTo). */
export function pageGateResponse(decision: PageGateDecision, requestUrl: string | URL): NextResponse | null {
  if (decision.action === 'pass') return null;
  if (decision.action === 'redirect') {
    // location 은 항상 `/${lang}/required-agreement…` 다. 요청 출처 밖으로 나가지 않는다.
    const response = NextResponse.redirect(new URL(decision.location, requestUrl), 307);
    response.headers.set('Cache-Control', CACHE_CONTROL);
    return response;
  }
  const headers: Record<string, string> = { 'Cache-Control': CACHE_CONTROL };
  const body: Record<string, unknown> = { success: false, error: MESSAGES[decision.code], code: decision.code };
  if (decision.status === 503) {
    headers['Retry-After'] = '5';
    body.retryable = true;
  }
  return NextResponse.json(body, { status: decision.status, headers });
}
