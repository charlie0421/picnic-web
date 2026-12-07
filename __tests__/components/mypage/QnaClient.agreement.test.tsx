/**
 * PICNIC-3353 D12: 문의 목록은 본인 문의의 상태 변경(qna_threads)을 확인 기록이 가리키는 회원일 때만 구독한다.
 * 기록을 잃으면 다시 그리기를 기다리지 않고 지우는 호출 안에서 구독을 끝낸다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';

const channel: { on: ReturnType<typeof vi.fn>; subscribe: ReturnType<typeof vi.fn> } = {
  on: vi.fn(),
  subscribe: vi.fn(),
};
const client = { channel: vi.fn(() => channel), removeChannel: vi.fn() };

vi.mock('@/lib/supabase/client', () => ({ createBrowserSupabaseClient: () => client }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/ko/mypage/qna',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/hooks/useTranslations', () => ({ useTranslations: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useLanguage', () => ({ useLanguage: () => ({ currentLanguage: 'ko' }) }));
vi.mock('@/hooks/useWithdrawalGuard', () => ({ useWithdrawalGuard: () => async () => false }));

import QnaClient from '@/app/[lang]/(mypage)/mypage/qna/QnaClient';
import { clearProfileConfirmation, markProfileConfirmed } from '@/lib/supabase/auth-store-profile-confirmation';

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

beforeEach(() => {
  vi.clearAllMocks();
  channel.on.mockReturnValue(channel);
  channel.subscribe.mockReturnValue(channel);
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ success: false }) })));
  clearProfileConfirmation();
});

afterEach(() => {
  clearProfileConfirmation();
  vi.unstubAllGlobals();
});

describe('QnaClient — 문의 상태 실시간 구독(D12)', () => {
  it('확인 기록이 없으면 구독하지 않는다', () => {
    renderList();
    expect(client.channel).not.toHaveBeenCalled();
  });

  it('기록이 있으면 구독하고, 기록이 지워지면 지우는 호출 안에서 구독을 끝낸다', () => {
    markProfileConfirmed('user-1');
    const view = renderList();
    expect(client.channel).toHaveBeenCalledTimes(1);
    expect(channel.subscribe).toHaveBeenCalledTimes(1);
    // 확인한 회원의 행만 구독한다. 다른 탭이 계정을 바꿔 채널의 토큰이 바뀌어도 그 계정의 행은 대상이 아니다.
    expect(channel.on).toHaveBeenCalledWith(
      'postgres_changes',
      expect.objectContaining({ table: 'qna_threads', filter: 'user_id=eq.user-1' }),
      expect.any(Function),
    );
    act(() => {
      clearProfileConfirmation('user-1');
      expect(client.removeChannel).toHaveBeenCalledTimes(1);
    });
    view.unmount();
    expect(client.removeChannel).toHaveBeenCalledTimes(1);
  });

  it('화면이 열린 뒤 기록이 남으면 그때 구독한다', () => {
    renderList();
    act(() => { markProfileConfirmed('user-1'); });
    expect(client.channel).toHaveBeenCalledTimes(1);
  });
});
