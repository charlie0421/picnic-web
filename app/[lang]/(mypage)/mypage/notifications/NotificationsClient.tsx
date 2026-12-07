'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { NotificationInboxService, getLocalizedText } from '@/lib/data-fetching/client/notification-service';
import type { UserNotification } from '@/types/notification';
import { useTranslations } from '@/hooks/useTranslations';
import { useAuth } from '@/hooks/useAuth';
import PortalGuard from '@/components/PortalGuard';
import { PortalType } from '@/utils/enums';
import { useConfirmedProfileUserId } from '@/hooks/useConfirmedProfileUserId';
import { getConfirmedProfileUserId } from '@/lib/supabase/auth-store-profile-confirmation';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import { createMemberRequestDeadline, openMemberRequest, type MemberRequest } from '@/lib/supabase/member-request';

const mergeNotificationLists = (
  previous: UserNotification[],
  incoming: UserNotification[],
  reset: boolean
) => {
  const base = reset ? [] : previous;
  const map = new Map<string, UserNotification>();

  base.forEach((item) => {
    map.set(String(item.id), item);
  });

  incoming.forEach((item) => {
    map.set(String(item.id), item);
  });

  const merged = Array.from(map.values());
  const newlyAdded = merged.length - base.length;

  return { merged, newlyAdded };
};

// 목록과 페이지 위치는 그 목록을 읽은 회원의 것이다(D12). 다른 회원의 화면에서는 보이지 않는다.
type NotificationList = {
  owner: string | null;
  items: UserNotification[];
  from: number;
  hasMore: boolean;
};
const EMPTY_LIST: NotificationList = { owner: null, items: [], from: 0, hasMore: true };

interface NotificationsClientProps {
  initialUser: any;
  translations: Record<string, string>;
}

export default function NotificationsClient({
  initialUser,
  translations,
}: NotificationsClientProps) {
  const router = useRouter();
  const pathname = usePathname();
  const { t } = useTranslations();
  const { isAuthenticated } = useAuth();
  // 회원 알림은 프로필 확인 기록(/api/user/profile 200)이 가리키는 회원으로만 읽고 쓴다(PICNIC-3353, D12).
  // 세션의 사용자는 다른 탭의 로그인으로 동의 전 회원이 될 수 있어 쓰지 않는다.
  const confirmedUserId = useConfirmedProfileUserId();
  const supabase = useMemo(() => createBrowserSupabaseClient(), []);
  const [list, setList] = useState<NotificationList>(EMPTY_LIST);
  // 요청을 시작할 때 페이지 위치를 같은 렌더 밖에서 읽으려고 상태와 함께 둔다.
  const listRef = useRef<NotificationList>(EMPTY_LIST);
  // 진행 중인 요청과 그 회원. 늦게 온 이전 요청의 답은 이것으로 걸러 낸다.
  const inFlightRef = useRef<{ owner: string; controller: AbortController } | null>(null);
  const [loadingOwner, setLoadingOwner] = useState<string | null>(null);
  const limit = 20;
  const observerRef = useRef<IntersectionObserver | null>(null);
  const loadingRef = useRef<HTMLDivElement | null>(null);

  // 기록이 없거나 다른 회원이면 이전 목록을 같은 렌더에서 감춘다(효과를 기다리지 않는다).
  const visible = list.owner !== null && list.owner === confirmedUserId;
  const notifications = visible ? list.items : [];
  const loading = loadingOwner !== null && loadingOwner === confirmedUserId;
  // 첫 페이지를 읽는 동안에도 로딩 표시를 보여 준다.
  const hasMore = visible ? list.hasMore : loading;

  const commitList = useCallback((next: NotificationList) => {
    listRef.current = next;
    setList(next);
  }, []);

  // 현재 언어 추출
  const currentLang = pathname?.split('/')[1] || 'ko';

  // 알림 목록 로드. reset 은 첫 페이지부터 새로 읽는다.
  const loadNotifications = useCallback(
    async (reset = false) => {
      const memberId = getConfirmedProfileUserId();
      if (!memberId) return;
      const current = inFlightRef.current;
      if (!reset) {
        // 같은 회원의 요청이 진행 중이면 다음 페이지를 건너뛴다. 다음 페이지는 그 회원의 목록에만 붙인다.
        if (current?.owner === memberId || listRef.current.owner !== memberId) return;
      }
      // 첫 페이지는 진행 중인 요청(이전 회원 포함)을 끊고 늘 새로 시작한다.
      current?.controller.abort();
      const mine = { owner: memberId, controller: new AbortController() };
      inFlightRef.current = mine;
      setLoadingOwner(memberId);
      const startFrom = reset ? 0 : listRef.current.from;

      let member: MemberRequest | null = null;
      try {
        // 확인한 회원의 세션 토큰으로만 읽는다. 기록을 잃으면 곧바로 중단하고 답을 버린다.
        member = await openMemberRequest(supabase, memberId, { outer: mine.controller.signal });
        if (!member) return;
        // SDK 가 세션을 기다리는 동안에도 신호가 중단되면 바로 끝낸다. 중단은 오류로 남기지 않는다.
        const items = await member.race(
          NotificationInboxService.fetchNotifications({
            from: startFrom,
            limit,
            userId: memberId,
            signal: member.signal,
            authorization: member.authorization,
          }),
        );
        if (inFlightRef.current !== mine || member.signal.aborted) return;
        if (getConfirmedProfileUserId() !== memberId) return;

        const base = !reset && listRef.current.owner === memberId ? listRef.current : { ...EMPTY_LIST, owner: memberId };
        const { merged, newlyAdded } = mergeNotificationLists(base.items, items, false);
        commitList({
          owner: memberId,
          items: merged,
          from: reset ? merged.length : base.from + newlyAdded,
          hasMore: items.length === limit && newlyAdded > 0,
        });
      } catch (error) {
        if (!mine.controller.signal.aborted && !member?.signal.aborted) console.error('알림 로드 실패:', error);
      } finally {
        member?.close();
        // 다음 요청이 대신했으면 그 요청의 로딩 상태를 건드리지 않는다.
        if (inFlightRef.current === mine) {
          inFlightRef.current = null;
          setLoadingOwner(null);
        }
      }
    },
    [supabase, limit, commitList]
  );

  // 초기 로드. 확인 기록은 프로필 로드 뒤에 남으므로 기록이 생기거나 바뀌면 다시 읽는다.
  useEffect(() => {
    if (isAuthenticated && confirmedUserId) {
      loadNotifications(true);
    }
  }, [isAuthenticated, confirmedUserId]);

  // 화면을 떠나면 진행 중인 요청을 끊는다.
  useEffect(
    () => () => {
      inFlightRef.current?.controller.abort();
      inFlightRef.current = null;
    },
    []
  );

  // 무한 스크롤 설정
  useEffect(() => {
    if (!hasMore || loading) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMore && !loading) {
          loadNotifications(false);
        }
      },
      { threshold: 0.1 }
    );

    if (loadingRef.current) {
      observer.observe(loadingRef.current);
    }

    observerRef.current = observer;

    return () => {
      if (observerRef.current) {
        observerRef.current.disconnect();
      }
    };
  }, [hasMore, loading, loadNotifications]);

  // 알림 읽음 처리
  const handleMarkAsRead = useCallback(
    async (notification: UserNotification) => {
      if (notification.isRead || !notification.userId) return; // 방송 알림은 읽음 처리 불가
      // 확인한 회원 자신의 알림일 때만, 그 회원의 세션 토큰으로 쓴다. 전송 틈에 기록이 지워지면 곧바로 중단한다.
      const memberId = getConfirmedProfileUserId();
      if (!memberId || notification.userId !== memberId) return;
      // 세션 읽기나 SDK 의 토큰 await 가 끝나지 않아도 클릭마다 감시가 쌓이지 않게 상한을 둔다.
      // 화면을 떠날 때 끊지 않는다. 알림을 눌러 이동하는 동안에도 읽음 처리는 끝나야 한다.
      const deadline = createMemberRequestDeadline();
      const member = await openMemberRequest(supabase, memberId, { outer: deadline.signal });
      if (!member) {
        deadline.clear();
        return;
      }

      // SDK 가 세션을 기다리는 동안에도 상한이나 기록 손실로 신호가 중단되면 바로 돌아간다.
      // 이 함수는 던지지 않는다. 알림을 눌러 이동하는 흐름이 읽음 처리 때문에 멈추지 않게 한다.
      let success = false;
      try {
        success = await member.race(
          NotificationInboxService.markAsRead(notification.id, {
            signal: member.signal,
            authorization: member.authorization,
          }),
        );
      } catch (error) {
        if (!member.signal.aborted) console.error('알림 읽음 처리 중 오류:', error);
      } finally {
        member.close();
        deadline.clear();
      }
      if (success && !member.signal.aborted) {
        const prev = listRef.current;
        if (prev.owner === memberId) {
          commitList({
            ...prev,
            items: prev.items.map((n) =>
              n.id === notification.id
                ? { ...n, isRead: true, readAt: new Date().toISOString() }
                : n
            ),
          });
        }
        // 헤더의 읽지 않은 알림 개수 갱신을 위한 이벤트 발생
        window.dispatchEvent(new CustomEvent('notification-read'));
      }
    },
    [supabase, commitList]
  );

  // 알림 클릭 처리
  const handleNotificationClick = useCallback(
    async (notification: UserNotification) => {
      // 읽음 처리 (이미 읽은 알림이 아니고 개인 알림인 경우)
      if (!notification.isRead && notification.userId) {
        await handleMarkAsRead(notification);
      }

      // action_url이 있으면 이동
      if (notification.actionUrl) {
        const url = notification.actionUrl;
        // 내부 링크인지 확인
        if (url.startsWith('/') || url.includes(window.location.hostname)) {
          router.push(url);
        } else {
          window.open(url, '_blank');
        }
        return;
      }

      // 타입별 네비게이션
      const data = notification.data || {};
      switch (notification.type) {
        case 'vote':
          const voteId = data['vote_id'] || data['id'];
          if (voteId) {
            router.push(`/${currentLang}/vote/${voteId}`);
          }
          break;
        case 'post':
          const postId = data['post_id'] || data['id'];
          if (postId) {
            router.push(`/${currentLang}/vote`);
          }
          break;
        case 'qna':
        case 'question_created':
        case 'answer_created':
          const questionId = data['question_id'] || data['id'];
          if (questionId) {
            router.push(`/${currentLang}/mypage/qna/${questionId}`);
          }
          break;
        default:
          console.log('처리되지 않은 알림 타입:', notification.type);
      }
    },
    [router, currentLang, handleMarkAsRead]
  );

  // 아이콘 및 색상 결정
  const getNotificationStyle = (type: string) => {
    switch (type) {
      case 'vote':
        return {
          icon: '🗳️',
          bgColor: 'bg-indigo-50',
          borderColor: 'border-indigo-200',
        };
      case 'qna':
      case 'answer_created':
      case 'question_created':
        return {
          icon: '💬',
          bgColor: 'bg-teal-50',
          borderColor: 'border-teal-200',
        };
      case 'post':
        return {
          icon: '📝',
          bgColor: 'bg-purple-50',
          borderColor: 'border-purple-200',
        };
      default:
        return {
          icon: '🔔',
          bgColor: 'bg-gray-50',
          borderColor: 'border-gray-200',
        };
    }
  };

  if (!isAuthenticated) {
    return (
      <PortalGuard type={PortalType.PRIVATE}>
        <div className="container mx-auto px-4 py-8">
          <div className="text-center">
            <p className="text-gray-600">{translations.notifications_error}</p>
          </div>
        </div>
      </PortalGuard>
    );
  }

  return (
    <div className="container mx-auto px-4 py-6 max-w-4xl">
      <h1 className="text-2xl font-bold mb-6">{translations.notifications_title}</h1>

      {notifications.length === 0 && !loading ? (
        <div className="text-center py-12">
          <p className="text-gray-500 text-lg">{translations.notifications_empty}</p>
        </div>
      ) : (
        <div className="space-y-3">
          {notifications.map((notification) => {
            const style = getNotificationStyle(notification.type);
            const title = getLocalizedText(
              typeof notification.title === 'object' ? notification.title : { ko: notification.title as string },
              currentLang
            );
            const body = getLocalizedText(
              typeof notification.body === 'object' ? notification.body : { ko: notification.body as string },
              currentLang
            );

            return (
              <div
                key={notification.id}
                onClick={() => handleNotificationClick(notification)}
                className={`
                  p-4 rounded-lg border cursor-pointer transition-all
                  ${style.bgColor} ${style.borderColor}
                  ${notification.isRead ? 'opacity-75' : 'opacity-100'}
                  hover:shadow-md hover:scale-[1.01]
                `}
              >
                <div className="flex items-start gap-3">
                  <div className="text-2xl flex-shrink-0">{style.icon}</div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <h3
                        className={`
                          text-base font-medium mb-1
                          ${notification.isRead ? 'font-normal' : 'font-bold'}
                        `}
                      >
                        {title}
                      </h3>
                      {!notification.isRead && notification.userId && (
                        <span className="flex-shrink-0 w-2 h-2 bg-blue-500 rounded-full mt-2"></span>
                      )}
                    </div>
                    <p className="text-sm text-gray-600 mb-2 line-clamp-2">{body}</p>
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-gray-400">
                        {notification.createdAt
                          ? new Date(notification.createdAt).toLocaleDateString(currentLang, {
                              year: 'numeric',
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : ''}
                      </span>
                      {notification.actionUrl && (
                        <span className="text-xs text-blue-600">자세히 보기 →</span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 무한 스크롤 로딩 인디케이터 */}
      {hasMore && (
        <div ref={loadingRef} className="py-8 text-center">
          {loading && (
            <div className="inline-block">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-gray-900"></div>
              <p className="mt-2 text-sm text-gray-500">{translations.notifications_loading}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

