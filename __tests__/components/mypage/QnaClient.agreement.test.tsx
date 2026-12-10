/**
 * PICNIC-3353 D12: 문의 목록은 본인 문의의 상태 변경(qna_threads)을 확인 기록이 가리키는 회원일 때만 구독한다.
 * 기록을 잃으면 다시 그리기를 기다리지 않고 지우는 호출 안에서 구독을 끝낸다.
 * JOIN 은 연결된 소켓에, 확인한 회원의 세션 토큰으로만 보낸다(lib/supabase/member-realtime.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { createFakeRealtimeClient } from '../../helpers/fake-realtime-client';

let sessionUser: string | null = 'user-1';
let fake = createFakeRealtimeClient({ sessionUser: () => sessionUser });

vi.mock('@/lib/supabase/client', () => ({ createBrowserSupabaseClient: () => fake.client }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/ko/mypage/qna',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/hooks/useTranslations', () => ({ useTranslations: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useLanguage', () => ({ useLanguage: () => ({ currentLanguage: 'ko' }) }));
vi.mock('@/hooks/useWithdrawalGuard', () => ({ useWithdrawalGuard: () => async () => false }));

import QnaClient from '@/app/[lang]/(mypage)/mypage/qna/QnaClient';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  markProfileConfirmed,
} from '@/lib/supabase/auth-store-profile-confirmation';
import { MEMBER_REALTIME_POLL_MS } from '@/lib/supabase/member-realtime';

const THREADS = [
  {
    id: 1,
    title: '문의',
    status: 'RECEIVED',
    category_code: null,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    user_id: 'user-1',
  },
] as any;

const renderList = () =>
  render(<QnaClient initialQnaThreads={THREADS} initialPagination={null} initialError={null} />);

const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  sessionUser = 'user-1';
  fake = createFakeRealtimeClient({ sessionUser: () => sessionUser });
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ success: false }) })));
  clearProfileConfirmation();
});

afterEach(() => {
  clearProfileConfirmation();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('QnaClient — 문의 상태 실시간 구독(D12)', () => {
  it('확인 기록이 없으면 구독하지 않는다', async () => {
    fake.open();
    renderList();
    await pass();
    expect(fake.client.channel).not.toHaveBeenCalled();
  });

  it('기록이 있으면 구독하고, 기록이 지워지면 지우는 호출 안에서 구독을 끝낸다', async () => {
    fake.open();
    markProfileConfirmed('user-1');
    const view = renderList();
    await pass();
    expect(fake.client.channel).toHaveBeenCalledTimes(1);
    const [channel] = fake.channels;
    expect(channel.subscribe).toHaveBeenCalledTimes(1);
    // 확인한 회원의 행만 구독한다. 다른 탭이 계정을 바꿔 채널의 토큰이 바뀌어도 그 계정의 행은 대상이 아니다.
    expect(channel.on).toHaveBeenCalledWith(
      'postgres_changes',
      expect.objectContaining({ table: 'qna_threads', filter: 'user_id=eq.user-1' }),
      expect.any(Function),
    );
    act(() => {
      clearProfileConfirmation('user-1');
      expect(fake.client.removeChannel).toHaveBeenCalledTimes(1);
    });
    view.unmount();
    expect(fake.client.removeChannel).toHaveBeenCalledTimes(1);
  });

  it('화면이 열린 뒤 기록이 남으면 그때 구독한다', async () => {
    fake.open();
    renderList();
    await pass();
    act(() => { markProfileConfirmed('user-1'); });
    await pass();
    expect(fake.client.channel).toHaveBeenCalledTimes(1);
  });

  it('소켓이 연결되기 전에는 채널을 만들지 않고 subscribe 도 부르지 않는다. 연결되면 구독한다', async () => {
    markProfileConfirmed('user-1');
    renderList();
    await pass(MEMBER_REALTIME_POLL_MS * 3);
    expect(fake.client.realtime.connect).toHaveBeenCalled();
    expect(fake.client.channel).not.toHaveBeenCalled();
    fake.open();
    await pass(MEMBER_REALTIME_POLL_MS);
    expect(fake.channels).toHaveLength(1);
    expect(fake.channels[0].subscribe).toHaveBeenCalledTimes(1);
    expect(fake.channels[0].joinedConnected).toBe(true);
  });

  it('연결을 기다리는 사이 기록을 잃으면 구독하지 않고, 연 빈 소켓을 닫는다', async () => {
    markProfileConfirmed('user-1');
    renderList();
    await pass(MEMBER_REALTIME_POLL_MS);
    act(() => { clearProfileConfirmation('user-1'); });
    fake.open();
    await pass(MEMBER_REALTIME_POLL_MS * 3);
    expect(fake.client.channel).not.toHaveBeenCalled();
    expect(fake.client.realtime.disconnect).toHaveBeenCalledTimes(1);
  });

  it('소켓 토큰이 세션 토큰과 다르면 setAuth 로 맞춘 뒤 그 토큰으로 구독한다', async () => {
    fake.open();
    fake.state.token = 'token-someone-else';
    markProfileConfirmed('user-1');
    renderList();
    await pass();
    expect(fake.setAuth).toHaveBeenCalledWith('token-user-1');
    expect(fake.channels[0].joinedToken).toBe('token-user-1');
  });

  it('세션이 다른 회원이면 구독하지 않고 확인 기록을 지운다', async () => {
    fake.open();
    sessionUser = 'user-2';
    markProfileConfirmed('user-1');
    renderList();
    await pass();
    expect(fake.client.channel).not.toHaveBeenCalled();
    expect(getConfirmedProfileUserId()).toBeNull();
  });

  it('언마운트하면 채널을 지운다', async () => {
    fake.open();
    markProfileConfirmed('user-1');
    const view = renderList();
    await pass();
    const [channel] = fake.channels;
    view.unmount();
    expect(fake.client.removeChannel).toHaveBeenCalledWith(channel);
  });
});
