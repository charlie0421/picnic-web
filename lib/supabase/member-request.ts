'use client';

/**
 * member-request.ts — 확인 기록(D12)이 가리키는 회원의 브라우저 요청 (PICNIC-3353)
 *
 * 회원 자신의 데이터를 읽거나 쓰는 SDK 요청은 기록이 그 회원을 가리키는 동안, 그 회원의 세션 토큰으로만
 * 실제 전송한다. SDK 는 전송 직전에 세션을 다시 읽어 토큰을 붙이므로, 여기서 읽은 세션의 사용자를 기록과
 * 대조하고 그 토큰을 Authorization 에 고정한다(호출자가 붙인 헤더는 SDK 가 바꾸지 않는다).
 * 기록을 잃으면 신호로 전송을 막는다. SDK 는 실제 fetch 전에 세션을 await 해서 그 틈을 신호로만 닫을 수 있다.
 * 신호는 그 세션 await 자체를 끝내지 못한다. 그래서 호출자는 SDK 호출을 race 로 기다린다. 신호가 중단되면
 * SDK 의 답을 기다리지 않고 바로 AbortError 로 이어 간다(세션 읽기가 끝나지 않아도 화면이 멈추지 않게).
 *
 * 호출자는 돌려받은 뒤 await 없이 바로 요청을 시작하고, signal 과 authorization 을 싣고, race 로 기다리고,
 * finally 에서 close 한다.
 * null(건너뜀)이나 신호 중단은 실패가 아니다: 오류 기록·실패 계수·사용자 오류를 남기지 않는다.
 */

import {
  getConfirmedProfileUserId,
  invalidateProfileConfirmation,
  watchProfileConfirmation,
} from './auth-store-profile-confirmation';

type SessionLike = { access_token?: unknown; user?: { id?: unknown } | null } | null | undefined;

/** 세션을 읽을 수 있는 브라우저 Supabase 클라이언트. */
export interface MemberSessionSource {
  auth: { getSession(): PromiseLike<{ data: { session: SessionLike } | null } | null | undefined> };
}

export interface MemberRequest {
  readonly userId: string;
  /** 기록을 잃거나 바깥 신호가 중단되면 중단된다. close 로는 중단되지 않는다. */
  readonly signal: AbortSignal;
  readonly accessToken: string;
  /** 'Bearer <accessToken>' */
  readonly authorization: string;
  /** 기록을 잃어 중단됐는지. */
  lost(): boolean;
  /** 감시와 바깥 신호 리스너를 정리한다. 여러 번 불러도 된다. */
  close(): void;
  /** untilAborted(work, signal). 신호가 중단되면 SDK 의 답을 기다리지 않고 AbortError 로 끝난다. */
  race<T>(work: PromiseLike<T>): Promise<T>;
}

/** 화면 수명과 묶이지 않는 일회성 요청(클릭·언어 변경)의 상한. */
export const MEMBER_REQUEST_DEADLINE_MS = 15_000;

/**
 * 바깥 신호가 없는 일회성 요청에 줄 상한 신호. 세션 읽기나 SDK 의 토큰 await 가 끝나지 않아도 상한이 지나면
 * 감시를 놓는다(호출마다 감시가 쌓이지 않게). 대상이 es5 라 AbortSignal.timeout 대신 타이머로 만든다.
 * 요청이 끝나면 clear 로 타이머를 지운다.
 */
export function createMemberRequestDeadline(ms: number = MEMBER_REQUEST_DEADLINE_MS): {
  signal: AbortSignal;
  clear(): void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

function abortError(): Error {
  const error = new Error('Member request aborted');
  error.name = 'AbortError';
  return error;
}

/**
 * work 처럼 끝난다. 그 전에 signal 이 중단되면(이미 중단됐어도) 바로 name 이 'AbortError' 인 오류로 거절한다.
 * 중단 뒤에 온 work 의 값과 거절은 조용히 버린다(처리되지 않은 거절을 남기지 않는다).
 * work 가 먼저 끝나도, 중단이 먼저 와도 중단 리스너를 뗀다.
 */
export function untilAborted<T>(work: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    // 이미 시작된 Promise 의 늦은 거절만 받아 둔다. 지연 실행 빌더(postgrest)는 then 을 부르면 요청을 시작하므로
    // 건드리지 않는다.
    if (work instanceof Promise) work.then(undefined, () => {});
    return Promise.reject(abortError());
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      // 끝나지 않는 work 가 신호를 잡고 있어도 이 리스너(와 그 클로저)가 남지 않게 뗀다.
      signal.removeEventListener('abort', onAbort);
      if (settled) return;
      settled = true;
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort);
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      settle();
    };
    try {
      work.then(
        (value) => finish(() => resolve(value)),
        (error) => finish(() => reject(error)),
      );
    } catch (error) {
      finish(() => reject(error));
    }
  });
}

export async function openMemberRequest(
  supabase: MemberSessionSource,
  userId: string,
  options: { outer?: AbortSignal } = {},
): Promise<MemberRequest | null> {
  const { outer } = options;
  // 이미 끝난 요청(숨김·언마운트·시간 초과)은 감시를 남기지 않는다.
  if (outer?.aborted) return null;
  if (getConfirmedProfileUserId() !== userId) return null;

  const controller = new AbortController();
  let lost = false;
  let closed = false;
  let stopWatch: () => void = () => {};
  const onOuterAbort = () => {
    controller.abort();
    close();
  };
  function close(): void {
    if (closed) return;
    closed = true;
    stopWatch();
    outer?.removeEventListener('abort', onOuterAbort);
  }
  stopWatch = watchProfileConfirmation(userId, () => {
    lost = true;
    controller.abort();
    close();
  });
  // 세션 읽기가 끝나지 않아도 바깥 신호가 감시를 멈추게 한다.
  outer?.addEventListener('abort', onOuterAbort);

  // 세션 읽기가 끝나지 않아도(인증 잠금을 쥔 토큰 갱신이 답하지 않는 등) 기록을 잃거나 바깥 신호가 중단되면
  // 그 답을 기다리지 않고 건너뛴다.
  let session: SessionLike = null;
  try {
    session = (await untilAborted(supabase.auth.getSession(), controller.signal))?.data?.session ?? null;
  } catch {
    session = null;
  }
  if (controller.signal.aborted) {
    close();
    return null;
  }
  const accessToken = session?.access_token;
  // 세션 읽기 실패는 로그아웃이 아니다. 기록은 그대로 두고 이번 요청만 건너뛴다.
  if (!session || typeof accessToken !== 'string' || accessToken.length === 0) {
    close();
    return null;
  }
  // 다른 탭의 로그인(서버 콜백의 쿠키 포함)은 SDK 이벤트 없이 세션만 바꿀 수 있다. 그 세션은 이 회원이 아니다.
  if (session.user?.id !== userId) {
    close();
    invalidateProfileConfirmation();
    return null;
  }

  return {
    userId,
    signal: controller.signal,
    accessToken,
    authorization: `Bearer ${accessToken}`,
    lost: () => lost,
    close,
    race: (work) => untilAborted(work, controller.signal),
  };
}
