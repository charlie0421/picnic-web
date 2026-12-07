import { Database } from './supabase';

export type UserNotificationRow = Database['public']['Tables']['user_notifications']['Row'];
export type BroadcastNotificationRow = Database['public']['Tables']['broadcast_notifications']['Row'];

export interface UserNotification {
  id: number;
  userId: string | null;
  title: string | Record<string, string>; // 다국어 지원: 문자열 또는 {"ko": "...", "en": "..."}
  body: string | Record<string, string>; // 다국어 지원
  data: Record<string, any> | null;
  actionUrl: string | null;
  type: string;
  isRead: boolean;
  createdAt: string | null;
  readAt: string | null;
}

export interface NotificationFetchOptions {
  from?: number;
  limit?: number;
  // 개인 알림의 회원. 주면 세션의 사용자를 묻지 않는다(다른 탭이 바꾼 세션을 따르지 않게, D12).
  userId?: string;
  // 개인 알림 조회의 중단 신호
  signal?: AbortSignal;
}

export interface NotificationService {
  fetchNotifications(options?: NotificationFetchOptions): Promise<UserNotification[]>;
  markAsRead(id: number): Promise<boolean>;
}

