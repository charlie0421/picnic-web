'use client';

import { useEffect, useState } from 'react';
import { NotificationInboxService } from '@/lib/data-fetching/client/notification-service';
import { getConfirmedProfileUserId } from '@/lib/supabase/auth-store-profile-confirmation';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import { openMemberRequest } from '@/lib/supabase/member-request';

const INTERVAL_MS = 30_000;
// 탭이 돌아오면 visibilitychange 와 focus 가 함께 온다. 이 안에 온 focus 는 같은 일로 본다.
const FOCUS_GAP_MS = 1_000;

/**
 * 읽지 않은 알림 수. 탭이 보이는 동안만 30초마다 센다.
 * 다시 보이거나 포커스를 받으면 바로 세고, 알림을 읽으면(`notification-read`) 다시 센다.
 * 프로필을 확인한 회원만 센다(PICNIC-3353 D12). 확인 기록이 userId 를 가리키지 않거나 세션이 그 회원이
 * 아니면 요청을 보내지 않고, 그 사이 기록이 지워졌으면 받은 답도 버린다. 요청은 그 세션의 토큰에 고정한다.
 * @param userId 셀 사람(확인 기록이 가리키는 본인). null 이면 세지 않는다.
 */
export function useUnreadNotificationCount(userId: string | null): number {
  const [counted, setCounted] = useState<{ userId: string; count: number } | null>(null);

  useEffect(() => {
    if (!userId) return;

    const supabase = createBrowserSupabaseClient();
    let pending: { at: number; outdated: boolean; request: AbortController } | null = null;
    let resumedAt = 0;
    let timer: ReturnType<typeof setInterval> | undefined;

    const drop = () => {
      pending?.request.abort();
      pending = null;
    };
    const refresh = async () => {
      if (document.visibilityState === 'hidden') return;
      // 답이 없는 요청은 다음 차례가 대신한다.
      if (pending && Date.now() - pending.at < INTERVAL_MS) return;
      drop();
      // 재로드 실패는 기록만 지우고 다시 그리기는 늦게 온다. 요청 직전에 기록을 다시 본다.
      if (getConfirmedProfileUserId() !== userId) return;
      const mine = { at: Date.now(), outdated: false, request: new AbortController() };
      pending = mine;
      // 숨김·다음 차례·정리로 중단되면 세션 읽기가 끝나지 않아도 감시를 멈춘다.
      const member = await openMemberRequest(supabase, userId, { outer: mine.request.signal });
      if (!member) {
        // 건너뛴 차례는 실패가 아니다. 다음 차례(포커스 포함)를 막지 않게 비운다.
        if (pending === mine) pending = null;
        return;
      }
      let count: number | null = null;
      try {
        // SDK 가 세션을 기다리는 동안에도 신호가 중단되면 바로 끝낸다. 중단된 차례가 다음 차례를 막지 않는다.
        count = await member.race(
          NotificationInboxService.getUnreadCount(userId, {
            signal: member.signal,
            authorization: member.authorization,
          }),
        );
      } catch (error) {
        if (!member.signal.aborted) console.error('읽지 않은 알림 개수 조회 실패:', error);
      } finally {
        member.close();
      }
      // 기록을 잃었으면 다음 차례가 기록을 다시 확인한다.
      if (member.lost() && pending === mine) pending = null;
      // 그사이 탭이 숨었거나, 다른 사람으로 바뀌었거나, 다음 차례가 대신했다
      if (pending !== mine) return;
      pending = null;
      // 기다리는 사이 확인 기록이 지워졌으면 그 답을 저장하지 않는다
      if (getConfirmedProfileUserId() !== userId) return;
      if (count !== null) setCounted({ userId, count });
      if (mine.outdated) refresh();
    };
    const follow = () => {
      clearInterval(timer);
      timer = undefined;
      drop();
      if (document.visibilityState === 'hidden') return;
      timer = setInterval(refresh, INTERVAL_MS);
      resumedAt = Date.now();
      refresh();
    };
    const onFocus = () => {
      if (Date.now() - resumedAt >= FOCUS_GAP_MS) refresh();
    };
    // 세는 동안 알림을 읽었으면 그 답은 이미 낡았다. 끝난 뒤 다시 센다.
    const onRead = () => {
      if (pending) pending.outdated = true;
      else refresh();
    };

    follow();
    document.addEventListener('visibilitychange', follow);
    window.addEventListener('focus', onFocus);
    window.addEventListener('notification-read', onRead);

    return () => {
      drop();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', follow);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('notification-read', onRead);
    };
  }, [userId]);

  // 다른 사람으로 바뀐 직후에는 이전 사람의 수를 보이지 않는다
  return counted && counted.userId === userId ? counted.count : 0;
}
