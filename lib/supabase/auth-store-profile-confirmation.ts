/**
 * auth-store-profile-confirmation.ts — 프로필 확인 기록 (PICNIC-3353 D12)
 *
 * 저장소의 프로필이 /api/user/profile 의 성공 응답에서 왔는지 사용자 id 로 기록한다.
 * 그 경로는 동의 전 회원을 거절하므로 이 기록이 브라우저의 동의 증거다.
 * 개발 환경 가짜 프로필은 같은 id 라도 증거가 아니라서 프로필과 따로 둔다.
 *
 * 재로드 실패는 저장소 상태를 바꾸지 않고 기록만 지운다. 화면이 그 변화를 알도록 구독할 수 있게 한다.
 */

let confirmedUserId: string | null = null;
const listeners = new Set<() => void>();

function setConfirmedUserId(next: string | null): void {
  if (confirmedUserId === next) return;
  confirmedUserId = next;
  // 구독자 하나의 오류가 다른 구독자나 기록을 바꾼 쪽(프로필 로드·로그아웃)을 멈추지 않게 한다.
  Array.from(listeners).forEach((listener) => {
    try {
      listener();
    } catch (error) {
      console.error('[profile-confirmation] listener failed', error);
    }
  });
}

/** 성공 응답에서만 부른다. */
export function markProfileConfirmed(userId: string): void {
  setConfirmedUserId(userId);
}

/** userId 를 주면 그 사용자의 기록일 때만 지운다. */
export function clearProfileConfirmation(userId?: string): void {
  if (userId === undefined || confirmedUserId === userId) setConfirmedUserId(null);
}

export function getConfirmedProfileUserId(): string | null {
  return confirmedUserId;
}

/** 기록이 실제로 바뀔 때 동기로 부른다. 반환값으로 구독을 끊는다. */
export function subscribeProfileConfirmation(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
