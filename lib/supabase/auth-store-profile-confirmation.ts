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
// 감시자는 바뀐 값 자체를 받는다. 앞 구독자가 기록을 곧바로 되돌려도 한 번 잃은 기록을 놓치지 않게 한다.
const watchers = new Set<(next: string | null) => void>();

function setConfirmedUserId(next: string | null): void {
  if (confirmedUserId === next) return;
  confirmedUserId = next;
  // 요청 중단이 다른 반응보다 먼저 일어나게 감시자를 먼저 부른다. 예외는 감시자 안에서 막는다.
  Array.from(watchers).forEach((watcher) => watcher(next));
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

// 브라우저 세션이 이 탭의 사용자에게서 떠난 횟수(로그아웃·다른 사용자의 세션). 기록과 달리 다시 오르지 않아,
// 진행 중인 프로필 요청이 그사이 세션이 바뀌었는지 응답 때 대조할 수 있다.
let sessionEpoch = 0;

export function getProfileConfirmationEpoch(): number {
  return sessionEpoch;
}

/** 세션이 이 탭의 사용자에게서 떠났을 때 부른다. 기록이 이미 비어 있어도 세대를 올리고 기록을 지운다. */
export function invalidateProfileConfirmation(): void {
  sessionEpoch += 1;
  setConfirmedUserId(null);
}

/** 기록이 실제로 바뀔 때 동기로 부른다. 반환값으로 구독을 끊는다. */
export function subscribeProfileConfirmation(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 기록이 userId 가 아니게 되는 순간 onLost 를 동기로 한 번 부른다. 반환값으로 감시를 멈춘다.
 * SDK 는 실제 전송 전에 세션을 await 하므로, 요청 직전 확인만으로는 그사이 지워진 기록을 막지 못한다.
 * onLost 에서 요청의 AbortController 를 중단해 그 틈을 닫는다. 부를 때 이미 아니면 바로 부른다.
 */
export function watchProfileConfirmation(userId: string, onLost: () => void): () => void {
  let active = true;
  const stop = () => {
    active = false;
    watchers.delete(watcher);
  };
  function watcher(next: string | null): void {
    if (!active || next === userId) return;
    stop();
    try {
      onLost();
    } catch (error) {
      console.error('[profile-confirmation] onLost failed', error);
    }
  }
  if (confirmedUserId !== userId) {
    watcher(confirmedUserId);
    return () => {};
  }
  watchers.add(watcher);
  return stop;
}
