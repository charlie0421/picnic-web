/**
 * PICNIC-3353 D12: 알림함 화면은 확인 기록이 가리키는 회원의 알림만 읽고 쓴다.
 *
 * 다른 탭이 동의 전 회원으로 로그인하면 세션 쿠키는 그 회원을 담는다. 그래서 auth.getUser() 로
 * 사용자를 고르지 않는다. SDK 는 실제 전송 전에 세션을 await 하므로, 그 틈에 기록이 지워지면
 * 중단 신호로 전송을 막는다. 아래 client mock 은 틈을 둔 뒤 신호가 중단되지 않았을 때만 보낸다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const A = 'user-a';

type Sent = { table: string; kind: 'select' | 'update'; filters: [string, unknown][] };
const sent: Sent[] = [];
const gaps: (() => void)[] = [];
let holdGap = false;
// 정해 두면 읽은 행의 user_id 를 이 값으로 돌려준다(필터와 다른 회원의 행).
let rowOwner: string | null = null;
const getUser = vi.fn(async () => ({ data: { user: { id: 'user-b' } } }));

const rowOf = (id: number, userId: string) => ({
  id,
  user_id: userId,
  title: { ko: `알림 ${id}` },
  body: { ko: '본문' },
  data: null,
  action_url: null,
  type: 'default',
  is_read: false,
  created_at: '2026-12-01T00:00:00Z',
  read_at: null,
});

function builder(table: string) {
  const state: Sent & { signal?: AbortSignal } = { table, kind: 'select', filters: [] };
  const run = async () => {
    if (table === 'user_notifications' && holdGap) {
      await new Promise<void>((resolve) => gaps.push(resolve));
    }
    if (state.signal?.aborted) {
      // postgrest-js 는 fetch 의 AbortError 를 던지지 않고 error 로 돌려준다.
      return { data: null, error: { message: 'AbortError: The user aborted a request.', code: '' } };
    }
    sent.push({ table: state.table, kind: state.kind, filters: state.filters });
    if (table === 'user_notifications' && state.kind === 'select') {
      const userId = state.filters.find(([key]) => key === 'user_id')?.[1] as string;
      return { data: [rowOf(1, rowOwner ?? userId)], error: null };
    }
    return { data: [], error: null };
  };
  const b: any = {
    select: () => b,
    order: () => b,
    limit: () => b,
    eq: (key: string, value: unknown) => { state.filters.push([key, value]); return b; },
    update: () => { state.kind = 'update'; return b; },
    abortSignal: (signal: AbortSignal) => { state.signal = signal; return b; },
    then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => run().then(resolve, reject),
  };
  return b;
}

vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({ auth: { getUser }, from: (table: string) => builder(table) }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/ko/mypage/notifications',
}));
vi.mock('@/hooks/useTranslations', () => ({ useTranslations: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('@/components/PortalGuard', () => ({ default: ({ children }: { children: unknown }) => children }));

import NotificationsClient from '@/app/[lang]/(mypage)/mypage/notifications/NotificationsClient';
import { clearProfileConfirmation, markProfileConfirmed } from '@/lib/supabase/auth-store-profile-confirmation';
import { NotificationInboxService } from '@/lib/data-fetching/client/notification-service';

const translations = {
  notifications_title: '알림',
  notifications_empty: '알림 없음',
  notifications_loading: '불러오는 중',
  notifications_error: '로그인 필요',
};

const userReads = () => sent.filter((s) => s.table === 'user_notifications' && s.kind === 'select');
const userWrites = () => sent.filter((s) => s.table === 'user_notifications' && s.kind === 'update');

async function flush() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

beforeEach(() => {
  sent.length = 0;
  gaps.length = 0;
  holdGap = false;
  rowOwner = null;
  getUser.mockClear();
  clearProfileConfirmation();
});

afterEach(() => {
  clearProfileConfirmation();
  vi.restoreAllMocks();
});

describe('NotificationsClient — 필수 약관 동의(D12)', () => {
  it('확인 기록이 없으면 회원 알림을 읽지 않고 세션의 사용자도 묻지 않는다', async () => {
    render(<NotificationsClient initialUser={null} translations={translations} />);
    await flush();
    expect(userReads()).toEqual([]);
    expect(getUser).not.toHaveBeenCalled();
  });

  it('확인 기록의 회원으로 한 번 읽는다. 세션의 사용자(다른 탭의 회원)를 쓰지 않는다', async () => {
    markProfileConfirmed(A);
    render(<NotificationsClient initialUser={null} translations={translations} />);
    await flush();
    expect(userReads()).toHaveLength(1);
    expect(userReads()[0].filters).toContainEqual(['user_id', A]);
    expect(getUser).not.toHaveBeenCalled();
    expect(await screen.findByText('알림 1')).toBeTruthy();
  });

  it('화면이 열린 뒤 기록이 남으면 그때 읽는다', async () => {
    render(<NotificationsClient initialUser={null} translations={translations} />);
    await flush();
    expect(userReads()).toEqual([]);
    act(() => { markProfileConfirmed(A); });
    await flush();
    expect(userReads()).toHaveLength(1);
  });

  it('전송 틈에서 기록이 지워지면 아무것도 보내지 않고 오류도 남기지 않는다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    holdGap = true;
    markProfileConfirmed(A);
    render(<NotificationsClient initialUser={null} translations={translations} />);
    await flush();
    expect(gaps).toHaveLength(1);

    act(() => { clearProfileConfirmation(A); });
    await act(async () => { gaps.splice(0).forEach((open) => open()); });
    await flush();

    expect(userReads()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(screen.queryByText('알림 1')).toBeNull();
  });

  describe('읽음 처리', () => {
    async function renderList() {
      markProfileConfirmed(A);
      render(<NotificationsClient initialUser={null} translations={translations} />);
      await flush();
      vi.spyOn(console, 'log').mockImplementation(() => {});
      return screen.findByText('알림 1');
    }

    it('기록이 그대로면 읽음 처리를 한 번 보낸다', async () => {
      const item = await renderList();
      fireEvent.click(item);
      await flush();
      expect(userWrites()).toHaveLength(1);
      expect(userWrites()[0].filters).toContainEqual(['id', 1]);
    });

    it('전송 틈에서 기록이 지워지면 읽음 처리를 보내지 않고 오류도 남기지 않는다', async () => {
      const item = await renderList();
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      holdGap = true;
      fireEvent.click(item);
      await flush();
      expect(gaps).toHaveLength(1);

      act(() => { clearProfileConfirmation(A); });
      await act(async () => { gaps.splice(0).forEach((open) => open()); });
      await flush();

      expect(userWrites()).toEqual([]);
      expect(error).not.toHaveBeenCalled();
    });

    it('기록이 알림의 회원과 다른 회원이면 읽음 처리를 부르지 않는다', async () => {
      rowOwner = 'user-c';
      const markAsRead = vi.spyOn(NotificationInboxService, 'markAsRead');
      const item = await renderList();
      fireEvent.click(item);
      await flush();
      expect(markAsRead).not.toHaveBeenCalled();
      expect(userWrites()).toEqual([]);
    });

    it('기록이 없으면 읽음 처리를 보내지 않는다', async () => {
      const item = await renderList();
      act(() => { clearProfileConfirmation(A); });
      fireEvent.click(item);
      await flush();
      expect(userWrites()).toEqual([]);
    });
  });
});
