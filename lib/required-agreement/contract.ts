/**
 * 필수 약관 동의 (PICNIC-3353) 공용 계약.
 *
 * 고정 서버 계약 (picnic-supabase 소유):
 *   get_required_agreement_status()
 *   submit_required_agreement(p_terms_accepted boolean, p_privacy_accepted boolean)
 * 두 함수 모두 { user_id, agreed, terms, privacy } JSON 객체 하나를 돌려준다.
 * terms/privacy 는 ISO 시각 또는 null 이다.
 *
 * 미들웨어(Edge)·서버·브라우저가 함께 쓰므로 서버 전용 모듈을 임포트하지 않는다.
 */
import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES } from '@/config/settings';

export const REQUIRED_AGREEMENT_STATUS_RPC = 'get_required_agreement_status';
export const REQUIRED_AGREEMENT_SUBMIT_RPC = 'submit_required_agreement';

/** 동의 화면 세그먼트. 화면 경로는 `/${lang}/required-agreement` 다. */
export const REQUIRED_AGREEMENT_SEGMENT = 'required-agreement';

/** 동의 전에도 열려 있는 본인 탈퇴 API (D9). */
export const SELF_DELETE_API_PATH = '/api/account/self-delete';

/** 본인 탈퇴 확인 값. 화면과 서버가 같은 값을 쓴다. 사용자에게 입력시키지 않는다(D9). */
export const SELF_DELETE_CONFIRMATION = 'DELETE_MY_ACCOUNT';

/** 동의 화면으로 보낸 이유. unavailable: 상태 조회 실패(D3). inactive: 비활성 계정(D5). */
export type AgreementRedirectReason = 'unavailable' | 'inactive';

export interface RequiredAgreementState {
  userId: string;
  agreed: boolean;
  terms: string | null;
  privacy: string | null;
}

export class AgreementContractError extends Error {
  constructor(readonly reason: string) {
    super(`REQUIRED_AGREEMENT_CONTRACT:${reason}`);
    this.name = 'AgreementContractError';
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/;

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && ISO_TIMESTAMP.test(value) && !Number.isNaN(Date.parse(value));
}

function timestampOrNull(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (isIsoTimestamp(value)) return value;
  throw new AgreementContractError(`${field}_NOT_ISO`);
}

/** RPC 응답을 엄격히 해석한다. 계약과 다르면 AgreementContractError. */
export function parseAgreementState(data: unknown): RequiredAgreementState {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new AgreementContractError('NOT_OBJECT');
  }
  const value = data as Record<string, unknown>;
  if (typeof value.user_id !== 'string' || value.user_id.trim() === '') {
    throw new AgreementContractError('USER_ID');
  }
  if (typeof value.agreed !== 'boolean') throw new AgreementContractError('AGREED');
  if (!('terms' in value) || !('privacy' in value)) throw new AgreementContractError('MISSING_FIELD');
  return {
    userId: value.user_id,
    agreed: value.agreed,
    terms: timestampOrNull(value.terms, 'TERMS'),
    privacy: timestampOrNull(value.privacy, 'PRIVACY'),
  };
}

/** 같은 현재 사용자이고, agreed 이며, 두 시각이 모두 있을 때만 동의 완료다. 행이 있다는 것만으로는 아니다. */
export function isAgreementComplete(state: RequiredAgreementState, userId: string): boolean {
  return (
    state.userId === userId &&
    state.agreed === true &&
    isIsoTimestamp(state.terms) &&
    isIsoTimestamp(state.privacy)
  );
}

const FRACTION = /\.(\d+)/;

/**
 * 시각을 순간으로 바꾼 비교 키. 제출 응답과 재조회의 표기(Z / +00:00, 소수 자릿수)가 달라도
 * 같은 순간이면 같다. Date 는 밀리초까지만 다루므로 Postgres 의 마이크로초는 따로 비교한다.
 */
function instantKey(value: string | null): string | null {
  if (value === null) return null;
  const fraction = (FRACTION.exec(value)?.[1] ?? '').replace(/0+$/, '');
  const seconds = Date.parse(value.replace(FRACTION, ''));
  return `${seconds}.${fraction}`;
}

export function sameAgreementState(a: RequiredAgreementState, b: RequiredAgreementState): boolean {
  return (
    a.userId === b.userId &&
    a.agreed === b.agreed &&
    instantKey(a.terms) === instantKey(b.terms) &&
    instantKey(a.privacy) === instantKey(b.privacy)
  );
}

const SUPPORTED = new Set<string>(SUPPORTED_LANGUAGES);

/** 첫 세그먼트가 지원 언어이면 그 언어, 아니면 null. 미들웨어처럼 정확히 일치할 때만 언어로 본다. */
export function localeOfPath(pathname: string): string | null {
  if (typeof pathname !== 'string') return null;
  const first = pathname.split('/')[1] ?? '';
  return SUPPORTED.has(first) ? first : null;
}

/** 링크에 넣을 언어. 지원하지 않는 값이 경로를 바꾸지 못하게 기본 언어로 바꾼다. */
function safeLang(lang: string): string {
  return typeof lang === 'string' && SUPPORTED.has(lang) ? lang : DEFAULT_LANGUAGE;
}

export type AgreementPathKind = 'exempt' | 'member' | 'public';

// D2: 약관을 읽고, 로그인·로그아웃하고, 동의하는 경로. 언어 접두어를 뗀 뒤 첫 세그먼트로 비교한다.
const EXEMPT_SEGMENTS = new Set([
  REQUIRED_AGREEMENT_SEGMENT,
  'terms',
  'privacy',
  'login',
  'review-login',
  'auth',
  'open-in-browser',
]);

// D3: 서버가 회원 정보를 읽어 응답에 싣는 화면.
const MEMBER_SEGMENTS = new Set(['mypage', 'ads']);

/** 경로를 풀어 세그먼트로 나눈다. 풀 수 없거나 경로 구조를 바꾸는 세그먼트가 있으면 null. */
function decodedSegments(pathname: string): string[] | null {
  const segments: string[] = [];
  for (const raw of pathname.split('/')) {
    if (raw === '') continue;
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (segment === '.' || segment === '..' || segment.includes('/') || segment.includes('\\')) return null;
    segments.push(segment);
  }
  return segments;
}

/** 언어 접두어를 뗀 경로로 분류한다(D2, D3). 세그먼트 경계로 비교한다. */
export function agreementPathKind(pathname: string): AgreementPathKind {
  const segments = decodedSegments(typeof pathname === 'string' ? pathname : '');
  // 해석할 수 없는 경로는 면제하지 않는다. 회원 화면으로 보면 조회 실패 때도 통과시키지 않는다.
  if (segments === null) return 'member';
  const rest = segments.length > 0 && SUPPORTED.has(segments[0]) ? segments.slice(1) : segments;
  const first = rest[0];
  if (first === undefined) return 'public';
  if (EXEMPT_SEGMENTS.has(first)) return 'exempt';
  if (MEMBER_SEGMENTS.has(first)) return 'member';
  return 'public';
}

// 동의 뒤 돌아가면 안 되는 경로: API 와 Next 내부 경로. 면제 경로는 agreementPathKind 로 따로 거른다.
const NON_RETURN_SEGMENTS = new Set(['api', '_next']);

const MAX_RETURN_LENGTH = 2048;

/**
 * 기본값은 `/${lang}`. 외부 URL·`//`·백슬래시·제어 문자·`/api`·`/_next`·면제 경로는 기본값.
 * 입력이 2048자를 넘거나, 돌려줄 경로를 encodeURIComponent 한 길이가 2048자를 넘어도 기본값.
 */
export function safeReturnPath(raw: string | null | undefined, lang: string): string {
  const fallback = `/${safeLang(lang)}`;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_RETURN_LENGTH) return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//')) return fallback;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return fallback;

  const base = 'http://return.invalid';
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return fallback;
  }
  if (url.origin !== base) return fallback;

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return fallback;
  }
  if (decodedPath.startsWith('//') || decodedPath.includes('\\')) return fallback;
  if (url.pathname === '/') return fallback;
  // 면제 검사처럼 푼 경로로 비교한다(/%61pi 도 /api). 대소문자는 라우터처럼 구분한다.
  if (NON_RETURN_SEGMENTS.has(decodedPath.split('/')[1] ?? '')) return fallback;
  // 동의·로그인·약관 화면으로 돌아가면 왕복이 생기거나 동의 화면이 자기를 가리킨다.
  if (agreementPathKind(url.pathname) === 'exempt') return fallback;

  const target = `${url.pathname}${url.search}${url.hash}`;
  // agreementPagePath 가 인코딩해 붙이므로 그 길이로도 제한한다. 한글은 인코딩하면 수십 배로 늘어 헤더 한도를 넘는다.
  if (encodeURIComponent(target).length > MAX_RETURN_LENGTH) return fallback;
  return target;
}

/** `/${lang}/required-agreement` + `returnTo`(기본값이면 생략) + `reason`. */
export function agreementPagePath(
  lang: string,
  returnTo?: string | null,
  reason?: AgreementRedirectReason,
): string {
  const language = safeLang(lang);
  const params: string[] = [];
  const target = safeReturnPath(returnTo, language);
  if (target !== `/${language}`) params.push(`returnTo=${encodeURIComponent(target)}`);
  if (reason) params.push(`reason=${encodeURIComponent(reason)}`);
  const query = params.length > 0 ? `?${params.join('&')}` : '';
  return `/${language}/${REQUIRED_AGREEMENT_SEGMENT}${query}`;
}

/**
 * JWT 클레임을 읽는다 (검증하지 않는다). 서버는 getUser(token) 으로 토큰을 따로
 * 검증한 뒤에만 이 값을 쓴다. Edge·브라우저 공용이라 Buffer 에 의존하지 않는다.
 */
export function decodeJwtClaims(token: unknown): Record<string, unknown> | null {
  if (typeof token !== 'string') return null;
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const padded = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
