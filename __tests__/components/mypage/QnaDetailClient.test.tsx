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
import { clearProfileConfirmation, markProfileConfirmed } from '@/lib/supabase/auth-store-profile-confirmation';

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

let client: { channel: ReturnType<typeof vi.fn>; removeChannel: ReturnType<typeof vi.fn> };

describe('QnaDetailClient attachment form', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    const channel = {
      on: vi.fn(),
      subscribe: vi.fn(),
    };
    channel.on.mockReturnValue(channel);
    channel.subscribe.mockReturnValue(channel);
    client = {
      channel: vi.fn(() => channel),
      removeChannel: vi.fn(),
    };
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
  });

  // PICNIC-3353 D12: 본인 문의의 상태 변경은 확인 기록이 가리키는 회원일 때만 구독한다.
  it('확인 기록이 없으면 문의 상태를 구독하지 않는다', () => {
    render(<QnaDetailClient thread={THREAD} />);
    expect(client.channel).not.toHaveBeenCalled();
  });

  it('기록이 있으면 구독하고, 기록이 지워지면 지우는 호출 안에서 구독을 끝낸다', () => {
    markProfileConfirmed('user-1');
    const view = render(<QnaDetailClient thread={THREAD} />);
    expect(client.channel).toHaveBeenCalledTimes(1);
    act(() => {
      clearProfileConfirmation('user-1');
      // 다시 그리기를 기다리지 않고 이미 끝냈다.
      expect(client.removeChannel).toHaveBeenCalledTimes(1);
    });
    view.unmount();
    expect(client.removeChannel).toHaveBeenCalledTimes(1);
  });

  it('언마운트하면 구독을 한 번 끝낸다', () => {
    markProfileConfirmed('user-1');
    const view = render(<QnaDetailClient thread={THREAD} />);
    view.unmount();
    expect(client.removeChannel).toHaveBeenCalledTimes(1);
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
