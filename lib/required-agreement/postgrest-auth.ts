/**
 * PostgREST 오류 공통 분류기 (PICNIC-3353).
 *
 * 서버 판정(server.ts)·미들웨어·브라우저 클라이언트(client.ts)가 같은 표를 쓴다.
 * 브라우저·Edge 에서도 불러오므로 서버 전용 의존성이 없다.
 *
 *   PGRST301: JWT 를 해석하지 못함 (서명·형식)
 *   PGRST302: 익명 요청 거절 (Bearer 없음)
 *   PGRST303: JWT 클레임 검증 실패 (만료 포함)
 *   28000   : Postgres 인증 거절
 */
export const SESSION_JWT_ERROR_CODES: ReadonlySet<string> = new Set(['PGRST301', 'PGRST302', 'PGRST303', '28000']);

/** 권한 거절. 동의 RPC 에서는 인증 필요 또는 비활성 계정이다. */
export const PERMISSION_DENIED_CODE = '42501';

/** 오류 객체의 문자열 code. 오류가 아니거나 code 가 문자열이 아니면 ''. */
export function postgrestErrorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null) return '';
  const code = (error as Record<string, unknown>).code;
  return typeof code === 'string' ? code : '';
}

/** 서버가 요청의 JWT(세션)를 거절했는가. 다시 로그인하거나 새 토큰이 필요하다. */
export function isSessionJwtError(error: unknown): boolean {
  return SESSION_JWT_ERROR_CODES.has(postgrestErrorCode(error));
}
