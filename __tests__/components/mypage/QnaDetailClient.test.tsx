import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { QnaThreadWithRelations } from '@/app/[lang]/(mypage)/mypage/qna/[thread_id]/qna-utils';

const mocks = vi.hoisted(() => ({
  createBrowserSupabaseClient: vi.fn(),
  useQnaForm: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useOptimistic: <State,>(state: State) => [state, vi.fn()],
  };
});
vi.mock(
  '@/app/[lang]/(mypage)/mypage/qna/[thread_id]/useQnaForm',
  () => ({ useQnaForm: mocks.useQnaForm }),
);
vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: mocks.createBrowserSupabaseClient,
}));
vi.mock('@/hooks/useTranslations', () => ({
  useTranslations: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    tDynamic: (key: string) => key,
  }),
}));
vi.mock('@/hooks/useLanguage', () => ({
  useLanguage: () => ({ currentLanguage: 'ko' }),
}));
vi.mock(
  '@/app/[lang]/(mypage)/mypage/qna/[thread_id]/QnaMessageList',
  () => ({ default: () => null }),
);
vi.mock(
  '@/app/[lang]/(mypage)/mypage/qna/[thread_id]/QnaMediaModal',
  () => ({ default: () => null }),
);

import QnaDetailClient from '@/app/[lang]/(mypage)/mypage/qna/[thread_id]/QnaDetailClient';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  markProfileConfirmed,
} from '@/lib/supabase/auth-store-profile-confirmation';
import { MEMBER_REALTIME_POLL_MS } from '@/lib/supabase/member-realtime';
import { createFakeRealtimeClient } from '../../helpers/fake-realtime-client';

const THREAD: QnaThreadWithRelations = {
  category_code: null,
  created_at: '2026-09-26T00:00:00.000Z',
  id: 1,
  status: 'RECEIVED',
  title: 'Attachment issue',
  updated_at: '2026-09-26T00:00:00.000Z',
  user_id: 'user-1',
  qna_messages: [],
};

// JOIN 은 연결된 소켓에, 확인한 회원의 세션 토큰으로만 보낸다(lib/supabase/member-realtime.ts).
let sessionUser: string | null = 'user-1';
let fake: ReturnType<typeof createFakeRealtimeClient>;
let client: ReturnType<typeof createFakeRealtimeClient>['client'];
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('QnaDetailClient attachment form', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    vi.useFakeTimers();
    sessionUser = 'user-1';
    fake = createFakeRealtimeClient({ sessionUser: () => sessionUser });
    fake.open();
    client = fake.client;
    mocks.createBrowserSupabaseClient.mockReturnValue(client);
    mocks.useQnaForm.mockReturnValue({
      attachments: [],
      previewUrls: [],
      isSubmitting: false,
      submitError: 'Unsupported attachment type.',
      fileInputRef: { current: null },
      formRef: { current: null },
      handleFileChange: vi.fn(),
      removeAttachment: vi.fn(),
      handleSubmit: vi.fn(),
      clearAll: vi.fn(),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        json: async () => ({ success: false }),
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearProfileConfirmation();
    vi.useRealTimers();
  });

  // PICNIC-3353 D12: 본인 문의의 상태 변경은 확인 기록이 가리키는 회원일 때만 구독한다.
  it('확인 기록이 없으면 문의 상태를 구독하지 않는다', async () => {
    render(<QnaDetailClient thread={THREAD} />);
    await pass();
    expect(client.channel).not.toHaveBeenCalled();
  });

  it('기록이 있으면 구독하고, 기록이 지워지면 지우는 호출 안에서 구독을 끝낸다', async () => {
    markProfileConfirmed('user-1');
    const view = render(<QnaDetailClient thread={THREAD} />);
    await pass();
    expect(client.channel).toHaveBeenCalledTimes(1);
    expect(fake.channels[0].on).toHaveBeenCalledWith(
      'postgres_changes',
      expect.objectContaining({ table: 'qna_threads', filter: 'id=eq.1' }),
      expect.any(Function),
    );
    act(() => {
      clearProfileConfirmation('user-1');
      // 다시 그리기를 기다리지 않고 이미 끝냈다.
      expect(client.removeChannel).toHaveBeenCalledTimes(1);
    });
    view.unmount();
    expect(client.removeChannel).toHaveBeenCalledTimes(1);
  });

  it('언마운트하면 구독을 한 번 끝낸다', async () => {
    markProfileConfirmed('user-1');
    const view = render(<QnaDetailClient thread={THREAD} />);
    await pass();
    view.unmount();
    expect(client.removeChannel).toHaveBeenCalledTimes(1);
  });

  it('소켓이 연결되기 전에는 채널을 만들지 않고 subscribe 도 부르지 않는다. 연결되면 구독한다', async () => {
    fake.state.connected = false;
    markProfileConfirmed('user-1');
    render(<QnaDetailClient thread={THREAD} />);
    await pass(MEMBER_REALTIME_POLL_MS * 3);
    expect(client.realtime.connect).toHaveBeenCalled();
    expect(client.channel).not.toHaveBeenCalled();
    fake.open();
    await pass(MEMBER_REALTIME_POLL_MS);
    expect(fake.channels).toHaveLength(1);
    expect(fake.channels[0].subscribe).toHaveBeenCalledTimes(1);
    expect(fake.channels[0].joinedConnected).toBe(true);
  });

  it('연결을 기다리는 사이 기록을 잃으면 구독하지 않고, 연 빈 소켓을 닫는다', async () => {
    fake.state.connected = false;
    markProfileConfirmed('user-1');
    render(<QnaDetailClient thread={THREAD} />);
    await pass(MEMBER_REALTIME_POLL_MS);
    act(() => { clearProfileConfirmation('user-1'); });
    fake.open();
    await pass(MEMBER_REALTIME_POLL_MS * 3);
    expect(client.channel).not.toHaveBeenCalled();
    expect(client.realtime.disconnect).toHaveBeenCalledTimes(1);
  });

  it('소켓 토큰이 세션 토큰과 다르면 setAuth 로 맞춘 뒤 그 토큰으로 구독한다', async () => {
    fake.state.token = 'token-someone-else';
    markProfileConfirmed('user-1');
    render(<QnaDetailClient thread={THREAD} />);
    await pass();
    expect(fake.setAuth).toHaveBeenCalledWith('token-user-1');
    expect(fake.channels[0].joinedToken).toBe('token-user-1');
  });

  it('세션이 다른 회원이면 구독하지 않고 확인 기록을 지운다', async () => {
    sessionUser = 'user-2';
    markProfileConfirmed('user-1');
    render(<QnaDetailClient thread={THREAD} />);
    await pass();
    expect(client.channel).not.toHaveBeenCalled();
    expect(getConfirmedProfileUserId()).toBeNull();
  });

  it('shows the submission error and limits selection to server-supported MIME types', () => {
    const { container } = render(<QnaDetailClient thread={THREAD} />);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Unsupported attachment type.',
    );
    expect(container.querySelector('input[type="file"]')).toHaveAttribute(
      'accept',
      'image/jpeg,image/jpg,image/png,image/gif,image/webp,image/avif,video/mp4,video/quicktime',
    );
  });
});
