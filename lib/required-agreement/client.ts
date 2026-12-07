/**
 * 필수 약관 동의 브라우저 클라이언트 (PICNIC-3353).
 *
 * 요청은 호출자가 넘긴 현재 세션 토큰으로만 보낸다. 제출은 사용자가 화면에서 명시적으로
 * 고른 두 동의를 그대로 보내며, 서버 응답의 같은 사용자·두 시각·agreed 를 확인한 뒤
 * 독립 재조회 결과와 비교한다. 동의 뒤 다른 요청을 자동으로 다시 보내지 않는다.
 *
 * 화면 문구는 kind 로 고른다(12개 언어). DB 원문 오류는 오류 객체·로그에 싣지 않는다.
 */
import {
  AgreementContractError,
  isAgreementComplete,
  parseAgreementState,
  REQUIRED_AGREEMENT_STATUS_RPC,
  REQUIRED_AGREEMENT_SUBMIT_RPC,
  sameAgreementState,
  type RequiredAgreementState,
} from './contract';
import { isSessionJwtError, PERMISSION_DENIED_CODE, postgrestErrorCode } from './postgrest-auth';

export interface AgreementRpcTransport {
  rpc(
    name: string,
    params: Record<string, unknown>,
    accessToken: string,
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

/** key = `${userId}:${session_id}`. 같은 사용자의 새 로그인도 다른 신원이다. */
export interface AgreementIdentity {
  key: string;
  userId: string;
  accessToken: string;
}

export type RequiredAgreementErrorKind =
  | 'SESSION'
  | 'SESSION_CHANGED'
  | 'FORBIDDEN'
  | 'INVALID'
  | 'NOT_INSTALLED'
  | 'CONTRACT'
  | 'MISMATCH'
  | 'UNAVAILABLE'
  | 'OUTCOME_UNKNOWN';

export class RequiredAgreementError extends Error {
  constructor(readonly kind: RequiredAgreementErrorKind) {
    super(`REQUIRED_AGREEMENT_${kind}`);
    this.name = 'RequiredAgreementError';
  }

  /** 같은 요청을 다시 보내거나 상태를 다시 읽어 해결될 수 있는 오류. */
  get retryable(): boolean {
    return (
      this.kind === 'UNAVAILABLE' ||
      this.kind === 'OUTCOME_UNKNOWN' ||
      this.kind === 'MISMATCH' ||
      this.kind === 'CONTRACT' ||
      this.kind === 'SESSION_CHANGED'
    );
  }
}

type CallMode = 'read' | 'command';

function classify(error: unknown, mode: CallMode): RequiredAgreementErrorKind {
  if (error instanceof RequiredAgreementError) return error.kind;
  if (error instanceof AgreementContractError) return 'CONTRACT';
  // 세션 JWT 거절은 서버·미들웨어와 같은 분류기로 판정한다.
  if (isSessionJwtError(error)) return 'SESSION';
  const code = postgrestErrorCode(error);
  if (code === PERMISSION_DENIED_CODE) return 'FORBIDDEN';
  if (code === '22023' || code === '22004') return 'INVALID';
  if (code === 'PGRST202') return 'NOT_INSTALLED';
  // 그 밖의 제출 실패는 저장됐을 수도 있다. 재조회로 확인하게 한다.
  return mode === 'command' ? 'OUTCOME_UNKNOWN' : 'UNAVAILABLE';
}

function toError(error: unknown, mode: CallMode): RequiredAgreementError {
  return error instanceof RequiredAgreementError ? error : new RequiredAgreementError(classify(error, mode));
}

async function call(
  transport: AgreementRpcTransport,
  name: string,
  params: Record<string, unknown>,
  identity: AgreementIdentity,
  mode: CallMode,
): Promise<RequiredAgreementState> {
  let result: { data: unknown; error: unknown };
  try {
    result = await transport.rpc(name, params, identity.accessToken);
  } catch (error) {
    throw toError(error, mode);
  }
  if (result.error) throw toError(result.error, mode);
  let state: RequiredAgreementState;
  try {
    state = parseAgreementState(result.data);
  } catch (error) {
    throw toError(error, mode);
  }
  // 이 토큰이 다른 사용자로 해석됐다. 이 화면의 사용자에 대한 답이 아니다.
  if (state.userId !== identity.userId) throw new RequiredAgreementError('SESSION_CHANGED');
  return state;
}

export interface AgreementChoice {
  termsAccepted: boolean;
  privacyAccepted: boolean;
}

export function createRequiredAgreementClient(transport: AgreementRpcTransport) {
  const readStatus = (identity: AgreementIdentity): Promise<RequiredAgreementState> =>
    call(transport, REQUIRED_AGREEMENT_STATUS_RPC, {}, identity, 'read');

  const submit = async (
    identity: AgreementIdentity,
    choice: AgreementChoice,
    options: { isCurrent?: () => boolean } = {},
  ): Promise<RequiredAgreementState> => {
    // 동의를 대신 만들지 않는다. 두 값이 정확히 true 일 때만 보낸다.
    if (choice.termsAccepted !== true || choice.privacyAccepted !== true) {
      throw new RequiredAgreementError('INVALID');
    }
    const isCurrent = () => !options.isCurrent || options.isCurrent();
    // 이미 다른 계정으로 바뀌었으면 이전 계정의 토큰으로 제출하지 않는다.
    if (!isCurrent()) throw new RequiredAgreementError('SESSION_CHANGED');
    const submitted = await call(
      transport,
      REQUIRED_AGREEMENT_SUBMIT_RPC,
      { p_terms_accepted: choice.termsAccepted, p_privacy_accepted: choice.privacyAccepted },
      identity,
      'command',
    );
    // 응답을 기다리는 동안 계정이 바뀌었으면 이전 토큰으로 재조회하지 않는다.
    if (!isCurrent()) throw new RequiredAgreementError('SESSION_CHANGED');
    if (!isAgreementComplete(submitted, identity.userId)) {
      throw new RequiredAgreementError('CONTRACT');
    }
    let reread: RequiredAgreementState;
    try {
      reread = await readStatus(identity);
    } catch (error) {
      // 제출 응답은 왔지만 재조회가 실패했다. 저장 여부를 단정하지 않는다.
      const kind = toError(error, 'read').kind;
      throw new RequiredAgreementError(kind === 'UNAVAILABLE' || kind === 'CONTRACT' ? 'MISMATCH' : kind);
    }
    if (!isCurrent()) throw new RequiredAgreementError('SESSION_CHANGED');
    if (!isAgreementComplete(reread, identity.userId) || !sameAgreementState(submitted, reread)) {
      throw new RequiredAgreementError('MISMATCH');
    }
    return reread;
  };

  return { readStatus, submit };
}

export function requiredAgreementErrorKind(error: unknown): RequiredAgreementErrorKind {
  return error instanceof RequiredAgreementError ? error.kind : classify(error, 'read');
}
