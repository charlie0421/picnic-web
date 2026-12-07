// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ count: vi.fn(), getSession: vi.fn() }));
vi.mock('@/lib/data-fetching/client/notification-service', () => ({ NotificationInboxService: { getUnreadCount: mocks.count } }));
// 요청은 확인한 회원의 세션 토큰으로 고정한다(lib/supabase/member-request.ts).
vi.mock('@/lib/supabase/client', () => ({ createBrowserSupabaseClient: () => ({ auth: { getSession: mocks.getSession } }) }));
vi.mock('@/lib/supabase/auth-store-profile-confirmation', async (importOriginal) =>
  (await import('../helpers/profile-confirmation-watches')).withWatchCounting(await importOriginal()));

import { useUnreadNotificationCount } from '@/hooks/useUnreadNotificationCount';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  markProfileConfirmed,
} from '@/lib/supabase/auth-store-profile-confirmation';
import { activeWatches } from '../helpers/profile-confirmation-watches';

type CountRequest = { signal: AbortSignal; authorization: string };
const sessionOf = (id: string) => ({ data: { session: { user: { id }, access_token: `token-${id}` } } });
const requestOf = (call: number) => mocks.count.mock.calls[call][1] as CountRequest;

let visibility: DocumentVisibilityState = 'visible';
const setVisibility = (next: DocumentVisibilityState) => act(async () => { visibility = next; document.dispatchEvent(new Event('visibilitychange')); });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const open = async (userId: string | null = 'user-1') => {
  const view = renderHook(({ id }: { id: string | null }) => useUnreadNotificationCount(id), { initialProps: { id: userId } });
  await pass(0);
  return view;
};

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  mocks.count.mockReset().mockResolvedValue(3);
  // 세션은 기록이 가리키는 회원과 같은 사용자다.
  mocks.getSession.mockReset().mockImplementation(async () => sessionOf(getConfirmedProfileUserId() ?? 'user-1'));
  // 헤더는 프로필을 확인한 회원만 넘긴다. 확인 기록이 그 회원을 가리키는 상태가 기본이다.
  markProfileConfirmed('user-1');
});
afterEach(() => {
  cleanup();
  clearProfileConfirmation();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useUnreadNotificationCount', () => {
  it('asks once at the start and then every 30 seconds, for the given user', async () => {
    const { result } = await open();
    expect(result.current).toBe(3);
    expect(mocks.count.mock.calls.map(([id]) => id)).toEqual(['user-1']);
    mocks.count.mockResolvedValue(4);
    await pass(29_999);
    expect(mocks.count).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(mocks.count).toHaveBeenCalledTimes(2);
    expect(result.current).toBe(4);
  });

  it('asks nothing without a user', async () => {
    const { result } = await open(null);
    await pass(120_000);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('notification-read'));
    await setVisibility('hidden');
    await setVisibility('visible');
    expect(mocks.count).not.toHaveBeenCalled();
    expect(result.current).toBe(0);
  });

  it('asks nothing while the tab is hidden, and once when it is visible again', async () => {
    await open();
    await setVisibility('hidden');
    expect(vi.getTimerCount()).toBe(0);
    await pass(10 * 60_000);
    expect(mocks.count).toHaveBeenCalledTimes(1);
    mocks.count.mockResolvedValue(9);
    await setVisibility('visible');
    expect(mocks.count).toHaveBeenCalledTimes(2);
    await pass(30_000);
    expect(mocks.count).toHaveBeenCalledTimes(3);
  });

  it('a hidden tab asks nothing on a focus or on a read notification', async () => {
    await open();
    await setVisibility('hidden');
    await act(async () => { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new CustomEvent('notification-read')); });
    await pass(60_000);
    expect(mocks.count).toHaveBeenCalledTimes(1);
  });

  it('a count that is repeated because a notification was read waits for a visible tab', async () => {
    const finish: ((count: number) => void)[] = [];
    mocks.count.mockImplementation(() => new Promise<number>((resolve) => { finish.push(resolve); }));
    await open();
    await act(async () => { window.dispatchEvent(new CustomEvent('notification-read')); });
    await setVisibility('hidden');
    await act(async () => { finish[0](5); });
    expect(mocks.count).toHaveBeenCalledTimes(1);
    await setVisibility('visible');
    expect(mocks.count).toHaveBeenCalledTimes(2);
  });

  it('a count from before the tab was hidden does not replace the one after it', async () => {
    const finish: ((count: number) => void)[] = [];
    mocks.count.mockImplementation(() => new Promise<number>((resolve) => { finish.push(resolve); }));
    const { result } = await open();
    await setVisibility('hidden');
    await pass(1_000);
    await setVisibility('visible');
    expect(mocks.count).toHaveBeenCalledTimes(2);
    await act(async () => { finish[1](7); });
    await act(async () => { finish[0](70); });
    expect(result.current).toBe(7);
  });

  it.each([0, 900])('asks once when the focus follows %i ms after the tab came back', async (delay) => {
    await open();
    await setVisibility('hidden');
    await pass(5_000);
    await setVisibility('visible');
    await pass(delay);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(mocks.count).toHaveBeenCalledTimes(2);
  });

  it('runs one timer under StrictMode', async () => {
    renderHook(() => useUnreadNotificationCount('user-1'), { wrapper: StrictMode });
    await pass(0);
    const first = mocks.count.mock.calls.length;
    await pass(30_000);
    expect(mocks.count.mock.calls.length - first).toBe(1);
  });

  it.each([
    ['the tab is hidden', async () => { await setVisibility('hidden'); }],
    ['another user is on screen', async (view: Awaited<ReturnType<typeof open>>) => { view.rerender({ id: 'user-2' }); }],
    ['the header is gone', async (view: Awaited<ReturnType<typeof open>>) => { view.unmount(); }],
    ['the next count takes over', async () => { await pass(30_000); }],
  ])('cancels the request in flight when %s', async (label, happen) => {
    mocks.count.mockImplementation(() => new Promise<number>(() => {}));
    const view = await open();
    const { signal } = requestOf(0);
    expect(signal.aborted).toBe(false);
    await happen(view);
    expect(signal.aborted).toBe(true);
    // 중단된 요청의 감시는 남지 않는다. 다음 차례가 대신하면 그 차례의 감시 하나만 있다.
    expect(activeWatches.count).toBe(label === 'the next count takes over' ? 1 : 0);
  });

  it('asks on a focus right after a regular count', async () => {
    await open();
    await pass(30_000);
    expect(mocks.count).toHaveBeenCalledTimes(2);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(mocks.count).toHaveBeenCalledTimes(3);
  });

  it('a tab that opens hidden waits until it is visible', async () => {
    visibility = 'hidden';
    const { result } = await open();
    await pass(60_000);
    expect(mocks.count).not.toHaveBeenCalled();
    await setVisibility('visible');
    expect(mocks.count).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(3);
  });

  it('asks once when the tab comes back with a focus event', async () => {
    let finish: (count: number) => void = () => {};
    await open();
    await setVisibility('hidden');
    mocks.count.mockImplementation(() => new Promise<number>((resolve) => { finish = resolve; }));
    await act(async () => {
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => { finish(1); });
    expect(mocks.count).toHaveBeenCalledTimes(2);
  });

  it('asks on a focus without a change of visibility', async () => {
    await open();
    await pass(1_000);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(mocks.count).toHaveBeenCalledTimes(2);
  });

  it('counts again when a notification is read during a count', async () => {
    const finish: ((count: number) => void)[] = [];
    mocks.count.mockImplementation(() => new Promise<number>((resolve) => { finish.push(resolve); }));
    const { result } = await open();
    await act(async () => { window.dispatchEvent(new CustomEvent('notification-read')); });
    expect(mocks.count).toHaveBeenCalledTimes(1);
    await act(async () => { finish[0](5); });
    expect(mocks.count).toHaveBeenCalledTimes(2);
    await act(async () => { finish[1](4); });
    expect(result.current).toBe(4);
    expect(mocks.count).toHaveBeenCalledTimes(2);
  });

  it('a failed count keeps the next ones going', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.count.mockRejectedValueOnce(new Error('offline'));
    const { result } = await open();
    expect(result.current).toBe(0);
    await pass(30_000);
    expect(result.current).toBe(3);
  });

  it('a count that never answers does not stop the next ones, and its late answer is dropped', async () => {
    const finish: ((count: number) => void)[] = [];
    mocks.count.mockImplementation(() => new Promise<number>((resolve) => { finish.push(resolve); }));
    const { result } = await open();
    await pass(5_000);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(mocks.count).toHaveBeenCalledTimes(1);
    await pass(25_000);
    expect(mocks.count).toHaveBeenCalledTimes(2);
    await act(async () => { finish[1](2); });
    await act(async () => { finish[0](50); });
    expect(result.current).toBe(2);
    await pass(30_000);
    expect(mocks.count).toHaveBeenCalledTimes(3);
  });

  it('a late answer for the previous user is dropped', async () => {
    const finish: ((count: number) => void)[] = [];
    mocks.count.mockImplementation(() => new Promise<number>((resolve) => { finish.push(resolve); }));
    const { result, rerender } = await open('user-1');
    markProfileConfirmed('user-2');
    rerender({ id: 'user-2' });
    // 새 차례는 세션을 읽은 뒤 요청한다.
    await pass(0);
    await act(async () => { finish[1](1); });
    await act(async () => { finish[0](99); });
    expect(result.current).toBe(1);
    expect(mocks.count.mock.calls.map(([id]) => id)).toEqual(['user-1', 'user-2']);
  });

  it('never shows the number of the previous user', async () => {
    const { result, rerender } = await open('user-1');
    expect(result.current).toBe(3);
    mocks.count.mockImplementation(() => new Promise<number>(() => {}));
    markProfileConfirmed('user-2');
    rerender({ id: 'user-2' });
    expect(result.current).toBe(0);
    await pass(0);
    expect(result.current).toBe(0);
  });

  it('shows 0 after the logout and stops', async () => {
    const { result, rerender } = await open('user-1');
    expect(result.current).toBe(3);
    rerender({ id: null });
    await pass(60_000);
    expect(result.current).toBe(0);
    expect(mocks.count).toHaveBeenCalledTimes(1);
  });

  // 재로드 실패는 기록만 지운다. 헤더가 다시 그려지기 전에 온 차례도 요청하지 않는다(PICNIC-3353 D12).
  it('asks nothing more once the confirmation is cleared, even before the hook renders again', async () => {
    const { result } = await open();
    expect(mocks.count).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(3);
    clearProfileConfirmation();
    await pass(30_000);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { window.dispatchEvent(new CustomEvent('notification-read')); });
    await pass(30_000);
    expect(mocks.count).toHaveBeenCalledTimes(1);
  });

  it('drops an answer that arrives after the confirmation is cleared', async () => {
    let finish: (count: number) => void = () => {};
    mocks.count.mockImplementation(() => new Promise<number>((resolve) => { finish = resolve; }));
    const { result } = await open();
    expect(mocks.count).toHaveBeenCalledTimes(1);
    clearProfileConfirmation();
    await act(async () => { finish(5); });
    expect(result.current).toBe(0);
  });

  // SDK 는 실제 전송 전에 세션을 await 한다. 이 mock 은 그 틈을 둔 뒤 신호가 중단되지 않았을 때만 "보낸다".
  // 중단되면 서비스처럼 0 을 돌려준다(notification-service 의 getUnreadCount).
  describe('the send gap of the SDK (session await before fetch)', () => {
    const sent: string[] = [];
    let openGap: () => void = () => {};
    const sentAuthorization: string[] = [];
    const sdkLikeCount = async (userId: string, request?: CountRequest) => {
      await new Promise<void>((resolve) => { openGap = resolve; });
      if (request?.signal.aborted) return 0;
      sent.push(userId);
      sentAuthorization.push(request?.authorization ?? '');
      return 8;
    };

    beforeEach(() => {
      sent.length = 0;
      sentAuthorization.length = 0;
      openGap = () => {};
    });

    it('sends nothing and logs nothing when the confirmation is cleared in the gap', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mocks.count.mockImplementation(sdkLikeCount);
      const { result } = await open();
      expect(mocks.count).toHaveBeenCalledTimes(1);

      clearProfileConfirmation();
      await act(async () => { openGap(); });
      await pass(0);

      expect(sent).toEqual([]);
      expect(result.current).toBe(0);
      expect(error).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it('aborts the request in flight at once when the confirmation is cleared', async () => {
      mocks.count.mockImplementation(() => new Promise<number>(() => {}));
      await open();
      const { signal } = requestOf(0);
      clearProfileConfirmation();
      expect(signal.aborted).toBe(true);
      expect(activeWatches.count).toBe(0);
    });

    it('a confirmation that comes back for the same user does not store the answer of the aborted request', async () => {
      mocks.count.mockImplementation(sdkLikeCount);
      const { result } = await open();
      clearProfileConfirmation();
      markProfileConfirmed('user-1');
      await act(async () => { openGap(); });
      expect(sent).toEqual([]);
      expect(result.current).toBe(0);
    });

    it('sends once on the normal path, with the pinned token of the confirmed member', async () => {
      mocks.count.mockImplementation(sdkLikeCount);
      const { result } = await open();
      await act(async () => { openGap(); });
      expect(sent).toEqual(['user-1']);
      expect(sentAuthorization).toEqual(['Bearer token-user-1']);
      expect(result.current).toBe(8);
      expect(activeWatches.count).toBe(0);
    });

    it('a session of another user sends nothing and clears the confirmation', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.getSession.mockImplementation(async () => sessionOf('user-2'));
      mocks.count.mockImplementation(sdkLikeCount);
      const { result } = await open();
      expect(mocks.count).not.toHaveBeenCalled();
      expect(getConfirmedProfileUserId()).toBeNull();
      expect(result.current).toBe(0);
      expect(error).not.toHaveBeenCalled();
      expect(activeWatches.count).toBe(0);
    });

    // SDK 의 세션 await 는 신호로 끝나지 않는다. 중단된 차례가 그 답을 기다리면 다음 차례(포커스)를 막는다.
    it('a count whose session read never ends does not block the next count once it is aborted', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.getSession.mockImplementationOnce(() => new Promise(() => {}));
      await open();
      expect(mocks.count).not.toHaveBeenCalled();
      await pass(1_000);
      clearProfileConfirmation();
      await pass(0);
      markProfileConfirmed('user-1');
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(mocks.count).toHaveBeenCalledTimes(1);
      expect(error).not.toHaveBeenCalled();
      expect(activeWatches.count).toBe(0);
    });

    it('a count that never answers does not block the next count once it is aborted, and logs nothing', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.count.mockImplementationOnce(() => new Promise<number>(() => {}));
      const { result } = await open();
      expect(mocks.count).toHaveBeenCalledTimes(1);
      await pass(1_000);
      clearProfileConfirmation();
      await pass(0);
      markProfileConfirmed('user-1');
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(mocks.count).toHaveBeenCalledTimes(2);
      expect(result.current).toBe(3);
      expect(error).not.toHaveBeenCalled();
    });

    it('keeps no watch when the tab hides while the session read never ends (m1)', async () => {
      mocks.getSession.mockImplementation(() => new Promise(() => {}));
      await open();
      expect(activeWatches.count).toBe(1);
      await setVisibility('hidden');
      expect(activeWatches.count).toBe(0);
      expect(mocks.count).not.toHaveBeenCalled();
    });
  });

  it('keeps counting every 30 seconds while the confirmation names the user', async () => {
    const { result } = await open();
    mocks.count.mockResolvedValue(6);
    await pass(30_000);
    expect(mocks.count.mock.calls.map(([id]) => id)).toEqual(['user-1', 'user-1']);
    expect(result.current).toBe(6);
  });

  it('stops after the header is gone', async () => {
    const { unmount } = await open();
    unmount();
    await pass(120_000);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('notification-read'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.count).toHaveBeenCalledTimes(1);
  });
});
