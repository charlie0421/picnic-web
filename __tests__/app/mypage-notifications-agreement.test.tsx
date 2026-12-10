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
const B = 'user-b-confirmed';

type Sent = {
  table: string;
  kind: 'select' | 'update';
  filters: [string, unknown][];
  authorization?: string;
  signal?: AbortSignal;
};
const sent: Sent[] = [];
const gaps: (() => void)[] = [];
let holdGap = false;
// 정해 두면 읽은 행의 user_id 를 이 값으로 돌려준다(필터와 다른 회원의 행).
let rowOwner: string | null = null;
// 정해 두면 읽은 행의 action_url 로 돌려준다.
let rowActionUrl: string | null = null;
// 참이면 읽음 처리 쓰기가 끝나지 않는다(SDK 가 세션 await 에서 멈춘 경우).
let hangWrites = false;
// 참이면 개인 알림 목록 읽기가 끝나지 않는다(SDK 가 세션 await 에서 멈춘 경우).
let hangReads = false;
const routerPush = vi.fn();
const getUser = vi.fn(async () => ({ data: { user: { id: 'user-b' } } }));
// 요청은 확인한 회원의 세션 토큰으로 고정한다(lib/supabase/member-request.ts). 기본 세션은 기록의 회원이다.
let sessionUser: () => string | null = () => null;
const getSession = vi.fn(async () => {
  const id = sessionUser();
  return { data: { session: id ? { user: { id }, access_token: `token-${id}` } : null } };
});

const rowOf = (id: number, userId: string) => ({
  id,
  user_id: userId,
  title: { ko: `알림 ${id}` },
  body: { ko: '본문' },
  data: null,
  action_url: rowActionUrl,
  type: 'default',
  is_read: false,
  created_at: '2026-12-01T00:00:00Z',
  read_at: null,
});

function builder(table: string) {
  const state: Sent = { table, kind: 'select', filters: [] };
  const run = async () => {
    if (table === 'user_notifications' && holdGap) {
      await new Promise<void>((resolve) => gaps.push(resolve));
    }
    if (table === 'user_notifications' && state.kind === 'update' && hangWrites) {
      // 신호로도 끝나지 않는다(SDK 의 세션 await 는 신호를 보지 않는다).
      await new Promise<void>(() => {});
    }
    if (table === 'user_notifications' && state.kind === 'select' && hangReads) {
      await new Promise<void>(() => {});
    }
    if (state.signal?.aborted) {
      // postgrest-js 는 fetch 의 AbortError 를 던지지 않고 error 로 돌려준다.
      return { data: null, error: { message: 'AbortError: The user aborted a request.', code: '' } };
    }
    sent.push({ ...state });
    if (table === 'user_notifications' && state.kind === 'select') {
      const userId = state.filters.find(([key]) => key === 'user_id')?.[1] as string;
      return { data: [rowOf(userId === B ? 2 : 1, rowOwner ?? userId)], error: null };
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
    setHeader: (name: string, value: string) => { if (name === 'Authorization') state.authorization = value; return b; },
    then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => run().then(resolve, reject),
  };
  return b;
}

vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({ auth: { getUser, getSession }, from: (table: string) => builder(table) }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: routerPush }),
  usePathname: () => '/ko/mypage/notifications',
}));
vi.mock('@/hooks/useTranslations', () => ({ useTranslations: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('@/components/PortalGuard', () => ({ default: ({ children }: { children: unknown }) => children }));

vi.mock('@/lib/supabase/auth-store-profile-confirmation', async (importOriginal) =>
  (await import('../helpers/profile-confirmation-watches')).withWatchCounting(await importOriginal()));

import NotificationsClient from '@/app/[lang]/(mypage)/mypage/notifications/NotificationsClient';
import { activeWatches } from '../helpers/profile-confirmation-watches';
import { MEMBER_REQUEST_DEADLINE_MS } from '@/lib/supabase/member-request';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  markProfileConfirmed,
} from '@/lib/supabase/auth-store-profile-confirmation';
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
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  sent.length = 0;
  gaps.length = 0;
  holdGap = false;
  rowOwner = null;
  rowActionUrl = null;
  hangWrites = false;
  hangReads = false;
  routerPush.mockClear();
  getUser.mockClear();
  getSession.mockClear();
  sessionUser = () => getConfirmedProfileUserId();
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

  it('개인 알림과 방송 알림을 확인한 회원의 세션 토큰과 같은 신호로 읽는다', async () => {
    markProfileConfirmed(A);
    render(<NotificationsClient initialUser={null} translations={translations} />);
    await flush();
    const personal = sent.find((s) => s.table === 'user_notifications');
    const broadcast = sent.find((s) => s.table === 'broadcast_notifications');
    expect(personal?.authorization).toBe(`Bearer token-${A}`);
    expect(broadcast?.authorization).toBe(`Bearer token-${A}`);
    expect(broadcast?.signal).toBeInstanceOf(AbortSignal);
    expect(broadcast?.signal).toBe(personal?.signal);
  });

  it('세션이 다른 회원이면 아무것도 읽지 않고 확인 기록을 지운다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    sessionUser = () => 'user-other';
    markProfileConfirmed(A);
    render(<NotificationsClient initialUser={null} translations={translations} />);
    await flush();
    expect(sent).toEqual([]);
    expect(getConfirmedProfileUserId()).toBeNull();
    expect(error).not.toHaveBeenCalled();
  });

  it('기록이 지워지면 A 의 알림을 곧바로 감춘다', async () => {
    markProfileConfirmed(A);
    render(<NotificationsClient initialUser={null} translations={translations} />);
    expect(await screen.findByText('알림 1')).toBeTruthy();
    act(() => { clearProfileConfirmation(A); });
    expect(screen.queryByText('알림 1')).toBeNull();
  });

  it('기록이 B 로 바뀌면 B 의 첫 페이지가 오기 전에도 A 의 알림을 감춘다', async () => {
    markProfileConfirmed(A);
    render(<NotificationsClient initialUser={null} translations={translations} />);
    expect(await screen.findByText('알림 1')).toBeTruthy();
    holdGap = true;
    act(() => { markProfileConfirmed(B); });
    expect(screen.queryByText('알림 1')).toBeNull();
    await flush();
    expect(gaps).toHaveLength(1);
    await act(async () => { gaps.splice(0).forEach((open) => open()); });
    await flush();
    expect(screen.getByText('알림 2')).toBeTruthy();
    expect(screen.queryByText('알림 1')).toBeNull();
  });

  it('A 의 요청이 진행 중이어도 B 의 첫 페이지를 시작하고, A 의 늦은 답은 아무것도 바꾸지 않는다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    holdGap = true;
    markProfileConfirmed(A);
    render(<NotificationsClient initialUser={null} translations={translations} />);
    await flush();
    expect(gaps).toHaveLength(1);
    const openA = gaps.shift()!;

    act(() => { markProfileConfirmed(B); });
    await flush();
    expect(gaps).toHaveLength(1);
    const openB = gaps.shift()!;

    // A 의 늦은 답: B 의 목록과 로딩 상태를 건드리지 않는다.
    await act(async () => { openA(); });
    await flush();
    expect(screen.queryByText('알림 1')).toBeNull();
    expect(screen.getByText(translations.notifications_loading)).toBeTruthy();

    await act(async () => { openB(); });
    await flush();
    expect(screen.getByText('알림 2')).toBeTruthy();
    expect(screen.queryByText('알림 1')).toBeNull();
    expect(userReads().map((r) => r.filters.find(([key]) => key === 'user_id')?.[1])).toEqual([B]);
    expect(userReads()[0].authorization).toBe(`Bearer token-${B}`);
    expect(error).not.toHaveBeenCalled();
  });

  // 같은 회원의 기록이 한 렌더 안에서 지워졌다가 다시 남으면 첫 페이지를 다시 읽지 않는다.
  // 끝나지 않는 읽기를 기다리면 로딩 상태가 그 요청에 묶여 다음 요청도 막힌다.
  it('목록 읽기가 끝나지 않는 동안 기록을 잃으면 그 요청을 끝내고 로딩 상태를 푼다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    hangReads = true;
    markProfileConfirmed(A);
    render(<NotificationsClient initialUser={null} translations={translations} />);
    await flush();
    expect(screen.getByText(translations.notifications_loading)).toBeTruthy();
    expect(activeWatches.count).toBe(1);

    act(() => {
      clearProfileConfirmation(A);
      markProfileConfirmed(A);
    });
    await flush();

    expect(screen.queryByText(translations.notifications_loading)).toBeNull();
    expect(screen.getByText(translations.notifications_empty)).toBeTruthy();
    expect(activeWatches.count).toBe(0);
    expect(error).not.toHaveBeenCalled();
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
      expect(userWrites()[0].authorization).toBe(`Bearer token-${A}`);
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

    it('세션 읽기가 끝나지 않아도 상한이 지나면 읽음 처리의 감시를 놓는다(m1)', async () => {
      const item = await renderList();
      expect(activeWatches.count).toBe(0);
      getSession.mockImplementationOnce(() => new Promise(() => {}));
      vi.useFakeTimers();
      try {
        fireEvent.click(item);
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(activeWatches.count).toBe(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(MEMBER_REQUEST_DEADLINE_MS); });
        expect(activeWatches.count).toBe(0);
        expect(userWrites()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    // SDK 의 세션 await 는 신호로 끝나지 않는다. 읽음 처리가 그 답을 기다리면 이동이 멈춘다(F-A).
    it.each([
      ['세션 읽기가 끝나지 않아도', () => { getSession.mockImplementationOnce(() => new Promise(() => {})); }],
      ['읽음 처리 쓰기가 끝나지 않아도', () => { hangWrites = true; }],
    ])('%s 상한이 지나면 알림의 링크로 이동하고 오류를 남기지 않는다', async (_name, hang) => {
      rowActionUrl = '/ko/vote/9';
      const item = await renderList();
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      hang();
      vi.useFakeTimers();
      try {
        fireEvent.click(item);
        await act(async () => { await vi.advanceTimersByTimeAsync(MEMBER_REQUEST_DEADLINE_MS - 1); });
        expect(routerPush).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        expect(routerPush).toHaveBeenCalledTimes(1);
        expect(routerPush).toHaveBeenCalledWith('/ko/vote/9');
        expect(activeWatches.count).toBe(0);
        expect(error).not.toHaveBeenCalled();
        // 중단한 쓰기는 보내지 않고 목록도 바꾸지 않는다.
        expect(userWrites()).toEqual([]);
        expect(screen.getByText('알림 1')).toBeTruthy();
      } finally {
        vi.useRealTimers();
      }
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
