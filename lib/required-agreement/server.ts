/**
 * 필수 약관 동의 서버 판정 (PICNIC-3353).
 *
 * 동의 상태는 항상 요청 사용자의 세션 클라이언트로 읽는다. 그래야
 * get_required_agreement_status() 의 auth.uid() 가 이 요청 사용자로 해석된다.
 * 관리자 키로 읽지 않는다(RPC EXECUTE 는 authenticated 에만 있다). 판정 실패는 fail-closed 다.
 *
 * 미들웨어(Edge)가 임포트하므로 next/headers 와 서버 세션 모듈을 쓰지 않는다.
 */
import { NextResponse } from 'next/server';
import { isAgreementComplete, parseAgreementState, REQUIRED_AGREEMENT_STATUS_RPC } from './contract';
import { isSessionJwtError, PERMISSION_DENIED_CODE, postgrestErrorCode } from './postgrest-auth';

// 메서드 문법으로 둔다. 매개변수가 양방향으로 검사되어, rpc 이름이 리터럴 유니온인
// SupabaseClient<Database>(createSupabaseServerClient) 도 그대로 넘길 수 있다.
type RpcCapable = {
  rpc(name: string, ...args: any[]): PromiseLike<{ data: unknown; error: unknown }>;
};

/**
 * agreed: 같은 현재 사용자의 두 동의가 모두 저장됨.
 * required: 동의가 없거나 불완전함.
 * unavailable: 일시 오류·형식 오류·다른 사용자 응답. 재시도 가능, 통과 불가.
 * session-expired: 서버가 JWT 를 거절함 (다시 로그인).
 * forbidden: 서버가 권한으로 거절함 (비활성 계정 등).
 */
export type AgreementGate = 'agreed' | 'required' | 'unavailable' | 'session-expired' | 'forbidden';

// 상태 RPC 가 답하지 않아도 회원 API 가 503 으로 끝나게 하는 기본 시간 제한.
export const AGREEMENT_READ_TIMEOUT_MS = 5000;

/** timeoutMs 안에 답이 없으면 unavailable. 던지지 않는다. */
export async function readAgreementGate(
  supabase: RpcCapable,
  userId: string,
  options: { timeoutMs?: number } = {},
): Promise<AgreementGate> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<AgreementGate>((resolve) => {
    timer = setTimeout(() => {
      console.error('[required-agreement] 동의 상태 조회 시간 초과');
      resolve('unavailable');
    }, options.timeoutMs ?? AGREEMENT_READ_TIMEOUT_MS);
  });
  try {
    return await Promise.race([readAgreementGateOnce(supabase, userId), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function readAgreementGateOnce(supabase: RpcCapable, userId: string): Promise<AgreementGate> {
  try {
    const { data, error } = await supabase.rpc(REQUIRED_AGREEMENT_STATUS_RPC);
    if (error) {
      if (isSessionJwtError(error)) return 'session-expired';
      const code = postgrestErrorCode(error);
      if (code === PERMISSION_DENIED_CODE) return 'forbidden';
      // DB 원문 오류는 남기지 않는다. 코드만 남긴다.
      console.error('[required-agreement] 동의 상태 조회 실패:', code || 'unknown');
      return 'unavailable';
    }
    const state = parseAgreementState(data);
    // 다른 사용자의 상태는 이 요청에 대한 진술이 아니다. 통과시키지 않는다.
    if (state.userId !== userId) {
      console.error('[required-agreement] 동의 상태 사용자 불일치');
      return 'unavailable';
    }
    return isAgreementComplete(state, userId) ? 'agreed' : 'required';
  } catch (e) {
    console.error('[required-agreement] 동의 상태 조회 예외:', (e as Error)?.name ?? 'unknown');
    return 'unavailable';
  }
}

// 사용자별 판정이므로 어떤 캐시에도 남기지 않는다.
const NO_STORE = { 'Cache-Control': 'no-store' };

// 화면 문구는 브라우저가 code 로 고른다(12개 언어). 여기 error 는 개발자용 설명이다.
const MESSAGES = {
  REQUIRED_AGREEMENT: 'You must agree to the Terms of Service and the Privacy Policy to continue.',
  ACCOUNT_INACTIVE: 'This account cannot use the service.',
  UNAUTHORIZED: 'Authentication required.',
  REQUIRED_AGREEMENT_UNAVAILABLE: 'Could not check the agreement status. Please try again later.',
} as const;

function errorResponse(status: number, code: keyof typeof MESSAGES, extra: Record<string, unknown> = {}): NextResponse {
  const headers: Record<string, string> = { ...NO_STORE };
  if (status === 503) headers['Retry-After'] = '5';
  return NextResponse.json({ success: false, error: MESSAGES[code], code, ...extra }, { status, headers });
}

/** agreed → null. required → 403 REQUIRED_AGREEMENT. forbidden → 403 ACCOUNT_INACTIVE.
 *  session-expired → 401 UNAUTHORIZED. unavailable → 503 REQUIRED_AGREEMENT_UNAVAILABLE. */
export function agreementGateResponse(gate: AgreementGate): NextResponse | null {
  switch (gate) {
    case 'agreed':
      return null;
    case 'required':
      return errorResponse(403, 'REQUIRED_AGREEMENT');
    case 'forbidden':
      return errorResponse(403, 'ACCOUNT_INACTIVE');
    case 'session-expired':
      return errorResponse(401, 'UNAUTHORIZED');
    case 'unavailable':
    default:
      // 알 수 없는 값도 통과시키지 않는다.
      return errorResponse(503, 'REQUIRED_AGREEMENT_UNAVAILABLE', { retryable: true });
  }
}

/**
 * 인증·탈퇴 확인을 마친 회원 API 에서 업무 조회·쓰기·외부 호출 전에 부른다(D6).
 * 통과면 null, 아니면 그대로 돌려줄 응답.
 */
export async function requireAgreementForUser(
  supabase: RpcCapable,
  userId: string,
  options?: { timeoutMs?: number },
): Promise<NextResponse | null> {
  return agreementGateResponse(await readAgreementGate(supabase, userId, options));
}
