import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { SELF_DELETE_CONFIRMATION, decodeJwtClaims } from '@/lib/required-agreement/contract';
import { reviewLoginEmail } from '@/lib/payment/portone-hosted/reviewer';
import { isReviewAccount } from '@/lib/payment/portone-hosted/access';
import { accessTokenOf, parseCookiePairs, resolveSessionCookies, sessionKeyOf } from '@/lib/supabase/session-cookies';

export const dynamic = 'force-dynamic';

/**
 * 본인 탈퇴 (PICNIC-3353 D9·D10).
 * POST /api/account/self-delete  { userId, sessionId, confirmation }
 *
 * 필수 약관에 동의하지 않는 회원에게 주는 탈퇴 경로다. 동의 전에도 열려 있고 동의 상태를 보지 않는다.
 * 다른 사용자를 삭제하는 경로가 아니다.
 *
 * delete-user 계약: 본문 { userId } 와 요청한 사용자 본인의 Bearer 토큰으로 POST 한다. 토큰의 사용자와
 * userId 가 같아야 하고, 성공이면 200 이다. service_role 은 쓰지 않는다.
 *
 * 쿠키: 이 응답은 Set-Cookie 를 싣지 않고 서버에서 signOut 하지 않는다. 응답이 늦게 도착하는 동안 같은
 * 브라우저에서 다른 계정으로 로그인했다면, 쿠키 쓰기가 새 계정의 세션을 지우거나 덮어쓸 수 있다.
 * 그래서 토큰은 요청 쿠키에서 직접 읽고 갱신하지 않는다(만료된 토큰은 401). 미들웨어는 /api 를 거치지 않는다.
 * 로컬 세션 정리는 화면이 같은 세션일 때만 한다.
 */

const NO_STORE = { 'Cache-Control': 'no-store' };
const BODY_KEYS = 'confirmation,sessionId,userId';

function fail(status: number, code: string, error: string, extra?: { retryable: true }) {
  const headers: Record<string, string> = { ...NO_STORE };
  if (status === 503) headers['Retry-After'] = '5';
  return NextResponse.json({ success: false, error, code, ...extra }, { status, headers });
}

/** 세션을 확인하지 못한 일시 장애. 삭제를 요청하지 않았다. */
const authUnavailable = () =>
  fail(503, 'AUTH_UNAVAILABLE', 'The auth server is temporarily unavailable. Try again.', { retryable: true });
const unauthorized = () => fail(401, 'UNAUTHORIZED', 'Sign in again.');

/** 브라우저가 붙이는 Origin 과 Sec-Fetch-Site 로 같은 출처 요청만 받는다. */
function isSameOriginRequest(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  if (originUrl.origin !== req.nextUrl.origin) return false;
  // 규칙: Origin 정확 일치가 통제다. Sec-Fetch-Site 가 없으면 받고(오래된 브라우저는 보내지 않는다),
  // 있으면 same-origin 만 받는다(same-site·cross-site·none 은 거절). 의도한 동작이다(F18).
  const fetchSite = req.headers.get('sec-fetch-site');
  return fetchSite === null || fetchSite === 'same-origin';
}

/** 인증 서버의 일시 장애(전송 실패·408·429·5xx). 실제 거절(400·401·403)과 구분한다. */
function isAuthOutage(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ((error as { name?: unknown }).name === 'AuthRetryableFetchError') return true;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' && (status === 0 || status === 408 || status === 429 || status >= 500);
}

function functionErrorStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const context = (error as { context?: unknown }).context;
  if (typeof context !== 'object' || context === null) return null;
  const status = (context as { status?: unknown }).status;
  return typeof status === 'number' ? status : null;
}

function errorName(error: unknown): string {
  return typeof error === 'object' && error !== null && typeof (error as { name?: unknown }).name === 'string'
    ? (error as { name: string }).name
    : 'unknown';
}

/**
 * D10: 외부 심사자가 함께 쓰는 결제 심사 계정은 웹에서 탈퇴할 수 없다.
 * 심사 사용자 id 는 이메일 설정과 상관없이 막는다. 이메일 비교만 심사 설정(reviewLoginEmail)이 켜져 있을 때 한다.
 */
function isReviewerAccount(user: { id: string; email?: string | null }): boolean {
  if (isReviewAccount(user.id)) return true;
  const reviewEmail = reviewLoginEmail();
  if (!reviewEmail) return false;
  return typeof user.email === 'string' && user.email.trim().toLowerCase() === reviewEmail;
}

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) {
    return fail(403, 'CROSS_ORIGIN_REJECTED', 'Cross-origin requests are not allowed.');
  }
  const contentType = req.headers.get('content-type') ?? '';
  if (contentType.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send a JSON request.');
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) {
    console.error('[self-delete] Supabase 설정 없음');
    return authUnavailable();
  }

  // 세션 쿠키를 읽기만 한다. 사본이 겹쳐 와도 다른 경로와 같은 세션을 고른다.
  let accessToken: string | null;
  try {
    const session = resolveSessionCookies(parseCookiePairs(req.headers.get('cookie')));
    accessToken = accessTokenOf(session, sessionKeyOf(supabaseUrl));
  } catch (error) {
    console.error('[self-delete] 세션 쿠키 읽기 실패:', errorName(error));
    return unauthorized();
  }
  const claims = decodeJwtClaims(accessToken);
  if (!accessToken || !claims) return unauthorized();

  // 세션을 저장하지 않는 클라이언트: 토큰을 갱신하거나 쿠키를 쓰지 않는다.
  const supabase = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  let user: { id: string; email?: string | null };
  try {
    const { data, error } = await supabase.auth.getUser(accessToken);
    if (error) {
      if (isAuthOutage(error)) return authUnavailable();
      return unauthorized();
    }
    const found = data?.user;
    if (!found || found.is_anonymous === true || claims.sub !== found.id) return unauthorized();
    user = found;
  } catch (error) {
    console.error('[self-delete] 사용자 확인 예외:', errorName(error));
    return authUnavailable();
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail(400, 'INVALID_REQUEST', 'Invalid request body.');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return fail(400, 'INVALID_REQUEST', 'Invalid request body.');
  }
  const input = body as Record<string, unknown>;
  if (
    Object.keys(input).sort().join(',') !== BODY_KEYS ||
    typeof input.userId !== 'string' ||
    typeof input.sessionId !== 'string' ||
    input.sessionId.length === 0 ||
    typeof input.confirmation !== 'string'
  ) {
    return fail(400, 'INVALID_REQUEST', 'Invalid request body.');
  }
  if (input.userId !== user.id) {
    return fail(403, 'SELF_ONLY', 'Only the signed-in account can be deleted.');
  }
  // 화면이 확인한 세션과 다른 세션(다른 탭에서 다시 로그인)이면 삭제하지 않는다.
  const sessionId = typeof claims.session_id === 'string' ? claims.session_id : null;
  if (sessionId === null || input.sessionId !== sessionId) {
    return fail(409, 'SESSION_CHANGED', 'The session changed. Reload and try again.');
  }
  if (input.confirmation !== SELF_DELETE_CONFIRMATION) {
    return fail(400, 'CONFIRMATION_REQUIRED', 'Confirmation is required.');
  }
  if (isReviewerAccount(user)) {
    return fail(403, 'SELF_DELETE_NOT_ALLOWED', 'This account cannot be deleted on the web.');
  }

  try {
    const { error } = await supabase.functions.invoke('delete-user', {
      body: { userId: user.id },
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (error) {
      const status = functionErrorStatus(error);
      if (status === 401 || status === 403) {
        return fail(403, 'SELF_DELETE_REJECTED', 'The account deletion was rejected. Sign in again.');
      }
      console.error('[self-delete] delete-user 실패:', status ?? errorName(error));
      return fail(502, 'SELF_DELETE_FAILED', 'The account deletion could not be confirmed.');
    }
  } catch (error) {
    // 결과를 알 수 없다. 성공으로 보고하지 않는다.
    console.error('[self-delete] delete-user 예외:', errorName(error));
    return fail(502, 'SELF_DELETE_FAILED', 'The account deletion could not be confirmed.');
  }

  return NextResponse.json({ success: true }, { status: 200, headers: NO_STORE });
}
