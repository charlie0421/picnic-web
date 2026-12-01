'use client';

import { useEffect, useState } from 'react';
import { NotificationInboxService } from '@/lib/data-fetching/client/notification-service';

const INTERVAL_MS = 30_000;

/**
 * 읽지 않은 알림 수. 탭이 보이는 동안만 30초마다 센다.
 * 다시 보이거나 포커스를 받으면 바로 세고, 알림을 읽으면(`notification-read`) 다시 센다.
 * @param userId 셀 사람. null 이면 세지 않는다.
 */
export function useUnreadNotificationCount(userId: string | null): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!userId) {
      setCount(0);
      return;
    }

    let active = true;
    let pending: { at: number; outdated: boolean } | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;

    const refresh = async () => {
      // 탭이 돌아오면 visibilitychange 와 focus 가 함께 온다. 한 번만 센다. 답이 없는 요청은 다음 차례가 대신한다.
      if (pending && Date.now() - pending.at < INTERVAL_MS) return;
      const mine = { at: Date.now(), outdated: false };
      pending = mine;
      try {
        const next = await NotificationInboxService.getUnreadCount(userId);
        if (active && pending === mine) setCount(next);
      } catch (error) {
        console.error('읽지 않은 알림 개수 조회 실패:', error);
      }
      if (pending !== mine) return;
      pending = null;
      if (active && mine.outdated) refresh();
    };
    const follow = () => {
      clearInterval(timer);
      timer = undefined;
      if (document.visibilityState === 'hidden') return;
      timer = setInterval(refresh, INTERVAL_MS);
      refresh();
    };
    // 세는 동안 알림을 읽었으면 그 답은 이미 낡았다. 끝난 뒤 다시 센다.
    const onRead = () => {
      if (pending) pending.outdated = true;
      else refresh();
    };

    follow();
    document.addEventListener('visibilitychange', follow);
    window.addEventListener('focus', refresh);
    window.addEventListener('notification-read', onRead);

    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', follow);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('notification-read', onRead);
    };
  }, [userId]);

  return count;
}
