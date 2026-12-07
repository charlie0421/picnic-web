'use client';

import { useSyncExternalStore } from 'react';
import {
  getConfirmedProfileUserId,
  subscribeProfileConfirmation,
} from '@/lib/supabase/auth-store-profile-confirmation';

// 서버 렌더에는 확인한 회원이 없다.
const noConfirmedUser = () => null;

/**
 * 프로필 확인 기록이 가리키는 사용자 id (PICNIC-3353 D12).
 * 재로드 실패는 저장소 상태를 바꾸지 않고 기록만 지우므로, 렌더 중 직접 읽지 말고 이 훅으로 구독한다.
 */
export function useConfirmedProfileUserId(): string | null {
  return useSyncExternalStore(subscribeProfileConfirmation, getConfirmedProfileUserId, noConfirmedUser);
}
