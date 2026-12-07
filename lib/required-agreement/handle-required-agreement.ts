/**
 * 필수 약관 동의 (PICNIC-3353) 브라우저 처리.
 *
 * 회원 API·서버 액션은 동의 전 요청을 `403 REQUIRED_AGREEMENT` 로 거절한다(리디렉션하지 않는다).
 * 브라우저 호출부는 이 응답을 받으면 동의 화면으로 한 번 이동하고 멈춘다.
 * 거절된 쓰기를 다시 보내거나 대기열에 넣지 않는다. 동의 뒤에는 사용자가 직접 다시 실행한다.
 */
import { DEFAULT_LANGUAGE } from '@/config/settings';
import { isChartHost } from '@/lib/charts/contract';
import { agreementPagePath, agreementPathKind, localeOfPath } from './contract';

export const REQUIRED_AGREEMENT_CODE = 'REQUIRED_AGREEMENT';
/** 동의 상태를 읽지 못한 503. 호출부는 평소의 일시 오류 상태로 보여 준다. */
export const REQUIRED_AGREEMENT_UNAVAILABLE_CODE = 'REQUIRED_AGREEMENT_UNAVAILABLE';

function codeOf(body: unknown): unknown {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  return (body as { code?: unknown }).code;
}

/** 403 이고 본문의 code 가 REQUIRED_AGREEMENT 일 때만 true. */
export function isRequiredAgreementResponse(status: number, body: unknown): boolean {
  return status === 403 && codeOf(body) === REQUIRED_AGREEMENT_CODE;
}

/** 서버 액션은 상태 코드 없이 `{ error, code }` 를 돌려준다. 그 결과용 판정이다. */
export function isRequiredAgreementResult(result: unknown): boolean {
  return codeOf(result) === REQUIRED_AGREEMENT_CODE;
}

/**
 * 공용 요청 함수가 동의 화면으로 이동시킨 뒤 던진다.
 * 호출부는 이 오류를 실패 문구 없이 무시한다(곧 화면을 떠난다).
 */
export class RequiredAgreementRedirect extends Error {
  constructor() {
    super(REQUIRED_AGREEMENT_CODE);
    this.name = 'RequiredAgreementRedirect';
  }
}

// 같은 화면의 여러 요청(지갑·소멸 예정·제출)이 함께 403 을 받아도 이동은 한 번만 시작한다.
const REDIRECT_DEDUPE_MS = 3000;
const recentRedirects = new WeakMap<object, number>();

function languageOf(win: Window, pathname: string): string {
  const fromPath = localeOfPath(pathname);
  if (fromPath) return fromPath;
  const htmlLang = String(win.document?.documentElement?.lang ?? '').toLowerCase();
  return localeOfPath(`/${htmlLang}`) ?? DEFAULT_LANGUAGE;
}

/**
 * 현재 경로 + 쿼리를 returnTo 로 동의 화면에 `location.assign` 한다.
 * 동의 화면을 포함한 면제 화면(약관·로그인 등, D2)에서는 아무것도 하지 않는다.
 * 약관을 새 탭에서 읽는 중에 배경 요청 하나로 화면을 빼앗지 않기 위해서다.
 * 차트 호스트에서도 이동하지 않는다. 그 호스트는 동의 화면을 주 호스트로 보내는데,
 * 세션 쿠키가 호스트 전용이라 거기서는 거절된 세션이 아니다(다른 계정이거나 로그아웃 상태).
 *
 * 지금 또는 중복 방지 시간 안에 이동을 시작했으면 true, 아무것도 하지 않았으면 false.
 */
export function redirectToRequiredAgreement(win: Window = globalThis.window): boolean {
  if (!win?.location) return false;
  const { pathname, search } = win.location;
  if (agreementPathKind(pathname) === 'exempt') return false;
  if (isChartHost(win.location.hostname)) return false;

  const now = Date.now();
  const last = recentRedirects.get(win);
  if (last !== undefined && now - last < REDIRECT_DEDUPE_MS) return true;
  recentRedirects.set(win, now);

  win.location.assign(agreementPagePath(languageOf(win, pathname), `${pathname}${search ?? ''}`));
  return true;
}

export type AgreementRequirementCheck = 'redirected' | 'unavailable' | 'not-required';

/**
 * 서버 액션이 거절됐을 때 호출부가 부른다. 서버 액션은 페이지 주소로 가는 POST 라
 * 동의 전 회원에게는 미들웨어가 JSON 403/503 으로 답하고, Next 클라이언트는 이를 일반 오류로 던진다.
 * 그래서 응답 대신 동의 상태를 직접 다시 읽어 판단한다. 던지지 않는다.
 *
 * - 동의 미완료 또는 조회가 권한 거절(FORBIDDEN): 동의 화면으로 보내고 'redirected'.
 *   이 화면이 동의 화면으로 갈 수 없으면(면제 화면·차트 호스트) 이동하지 않고 'unavailable'.
 * - 그 밖의 조회 실패: 'unavailable'(호출부의 일시 오류 상태).
 * - 세션이 없거나 동의 완료: 'not-required'(원래 오류를 그대로 처리).
 */
export async function redirectIfAgreementRequired(
  win: Window = globalThis.window,
): Promise<AgreementRequirementCheck> {
  try {
    // 브라우저 Supabase 클라이언트를 끌고 오므로 거절이 났을 때만 불러온다.
    const [identityModule, transportModule, clientModule, contractModule] = await Promise.all([
      import('./browser-identity'),
      import('./browser-transport'),
      import('./client'),
      import('./contract'),
    ]);
    const identity = await identityModule.readBrowserIdentity();
    if (!identity) return 'not-required';
    try {
      const state = await clientModule
        .createRequiredAgreementClient(transportModule.browserAgreementTransport)
        .readStatus(identity);
      if (contractModule.isAgreementComplete(state, identity.userId)) return 'not-required';
    } catch (error) {
      if (clientModule.requiredAgreementErrorKind(error) !== 'FORBIDDEN') return 'unavailable';
    }
    // 이동하지 못하면(면제 화면·차트 호스트) 화면이 그대로 남으므로 일시 오류로 답한다.
    return redirectToRequiredAgreement(win) ? 'redirected' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/**
 * 현재 로그인 회원의 프로필이 로드됐는지(D12). `/api/user/profile` 이 200 이었다는 뜻이고,
 * 그 경로는 동의 전 회원에게 403 이라 동의한 회원임을 뜻한다.
 * FCM 등록·프로필 언어 쓰기 같은 부수 효과는 이 값이 true 일 때만 시작한다.
 * 개발 환경 가짜 프로필은 같은 id 라도 API 확인 기록이 없어 false 다.
 */
export async function hasLoadedMemberProfile(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  try {
    // 인증 저장소는 Supabase 클라이언트를 함께 불러오므로 필요할 때만 읽는다.
    const [{ AuthStore }, { getConfirmedProfileUserId }] = await Promise.all([
      import('@/lib/supabase/auth-store'),
      import('@/lib/supabase/auth-store-profile-confirmation'),
    ]);
    const profile = AuthStore.getInstance().getState().userProfile;
    return !!profile && profile.id === userId && getConfirmedProfileUserId() === userId;
  } catch {
    return false;
  }
}
