/**
 * auth-store-profile-confirmation.ts — 프로필 확인 기록 (PICNIC-3353 D12)
 *
 * 저장소의 프로필이 /api/user/profile 의 성공 응답에서 왔는지 사용자 id 로 기록한다.
 * 그 경로는 동의 전 회원을 거절하므로 이 기록이 브라우저의 동의 증거다.
 * 개발 환경 가짜 프로필은 같은 id 라도 증거가 아니라서 프로필과 따로 둔다.
 */

let confirmedUserId: string | null = null;

/** 성공 응답에서만 부른다. */
export function markProfileConfirmed(userId: string): void {
  confirmedUserId = userId;
}

/** userId 를 주면 그 사용자의 기록일 때만 지운다. */
export function clearProfileConfirmation(userId?: string): void {
  if (userId === undefined || confirmedUserId === userId) confirmedUserId = null;
}

export function getConfirmedProfileUserId(): string | null {
  return confirmedUserId;
}
