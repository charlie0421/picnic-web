/**
 * PICNIC-3353 회원 기능 화면의 403 REQUIRED_AGREEMENT 처리.
 *
 * 화면은 동의 화면으로 한 번 이동하고 멈춘다. 실패 문구를 띄우거나 요청을 다시 보내지 않는다.
 * 503 REQUIRED_AGREEMENT_UNAVAILABLE 은 그 화면의 평소 일시 오류로 보여 준다.
 *
 * /mypage/qna/new 는 React 19 의 useActionState·폼 액션을 쓴다. 테스트 환경의 React 는 18.3 이라
 * 그 화면은 여기서 렌더링하지 않는다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';

const redirectMock = vi.fn();
const openReviewWindow = vi.fn();
const payPal = vi.hoisted(() => ({ initialize: vi.fn(async () => true), createOrder: vi.fn(), captureOrder: vi.fn(), getPayPal: vi.fn() }));

vi.mock('@/lib/required-agreement/handle-required-agreement', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/required-agreement/handle-required-agreement')>()),
  redirectToRequiredAgreement: (...args: unknown[]) => redirectMock(...args),
}));
vi.mock('@/lib/payment/portone-hosted/review-window', () => ({ openReviewWindow: (...args: unknown[]) => openReviewWindow(...args) }));
vi.mock('@/lib/payment/portone', () => ({ portOneService: { initialize: vi.fn(async () => true) } }));
vi.mock('@/lib/payment/paypal', () => ({ payPalService: payPal }));
vi.mock('@/hooks/useWithdrawalGuard', () => ({ useWithdrawalGuard: () => async () => false }));
vi.mock('@/hooks/useLanguage', () => ({ useLanguage: () => ({ currentLanguage: 'ko', formatDate: (d: string) => d }) }));
vi.mock('@/stores/languageStore', () => ({
  useLanguageStore: () => ({ t: (key: string) => key, currentLanguage: 'ko' }),
}));

import { RequiredAgreementRedirect } from '@/lib/required-agreement/handle-required-agreement';
import { PortOneReviewWindow } from '@/components/client/star-candy/PortOneReviewWindow';
import { usePaymentHandlers } from '@/components/client/star-candy/usePaymentHandlers';
import { useQnaForm } from '@/app/[lang]/(mypage)/mypage/qna/[thread_id]/useQnaForm';
import type { QnaThreadWithRelations, UiQnaMessage } from '@/app/[lang]/(mypage)/mypage/qna/[thread_id]/qna-utils';
import CandyHistoryClient from '@/app/[lang]/(mypage)/mypage/candy-history/CandyHistoryClient';

const REQUIRED = { success: false, error: 'Required agreement is missing.', code: 'REQUIRED_AGREEMENT' };
const UNAVAILABLE = { success: false, error: 'Could not check.', code: 'REQUIRED_AGREEMENT_UNAVAILABLE', retryable: true };
const response = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

let requestPayment: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  requestPayment = vi.fn();
  (window as unknown as { PortOne: unknown }).PortOne = { requestPayment };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PortOneReviewWindow (심사 계정 결제 시작)', () => {
  function renderWindow() {
    const onClose = vi.fn();
    render(<PortOneReviewWindow productId="STAR_100" preview={{ name: 'Star 100', amount: 1000 }} language="ko"
      t={(key) => key} onClose={onClose} />);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /TEST/ }));
    return onClose;
  }

  it('서버 액션이 REQUIRED_AGREEMENT 이면 동의 화면으로 가고 결제창을 열지 않는다', async () => {
    openReviewWindow.mockResolvedValue({ error: 'Required agreement is missing.', code: 'REQUIRED_AGREEMENT' });
    renderWindow();
    await waitFor(() => expect(redirectMock).toHaveBeenCalledTimes(1));
    expect(openReviewWindow).toHaveBeenCalledTimes(1);
    expect(requestPayment).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('REQUIRED_AGREEMENT_UNAVAILABLE 은 결제창을 열지 않고 평소 실패 문구를 보여 준다', async () => {
    openReviewWindow.mockResolvedValue({ error: 'Could not check.', code: 'REQUIRED_AGREEMENT_UNAVAILABLE' });
    renderWindow();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(redirectMock).not.toHaveBeenCalled();
    expect(requestPayment).not.toHaveBeenCalled();
  });
});

describe('usePaymentHandlers (PayPal 결제 시작)', () => {
  function renderHandlers() {
    return renderHook(() => usePaymentHandlers({
      user: { id: 'user-1', email: 'fan@example.com' } as never,
      selectedPaymentMethod: 'paypal' as never,
      processingProductId: null,
      setPendingPaymentId: vi.fn(),
      setStoredPaymentId: vi.fn(),
      router: { push: vi.fn() } as never,
      pathname: '/ko/star-candy',
      currentLanguage: 'ko',
      showLoginRequired: vi.fn() as never,
      t: (key: string) => key,
      ensureActiveMembership: async () => false,
    }));
  }
  const product = { id: 'STAR_100', product_name: 'Star 100', web_price_usd: 1, star_candy: 100, web_bonus_amount: 0 } as never;

  it('주문 생성이 동의 화면으로 이동시켰으면 실패 알림을 띄우지 않는다', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    payPal.createOrder.mockRejectedValue(new RequiredAgreementRedirect());
    const { result } = renderHandlers();
    await act(async () => { await result.current.handlePurchase(product); });
    expect(payPal.createOrder).toHaveBeenCalledTimes(1);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('그 밖의 실패는 기존처럼 실패 알림을 띄운다', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    payPal.createOrder.mockRejectedValue(new Error('Could not check.'));
    const { result } = renderHandlers();
    await act(async () => { await result.current.handlePurchase(product); });
    expect(alertSpy).toHaveBeenCalledWith('payment_failed');
  });
});

describe('useQnaForm (문의 메시지)', () => {
  const THREAD = {
    category_code: null, created_at: '2026-09-26T00:00:00.000Z', id: 1, status: 'RECEIVED', title: 't',
    updated_at: '2026-09-26T00:00:00.000Z', user_id: 'user-1', qna_messages: [],
  } as QnaThreadWithRelations;

  function Harness() {
    const [messages, setMessages] = useState<UiQnaMessage[]>([]);
    const form = useQnaForm({ thread: THREAD, messages, setMessages, addOptimisticMessage: vi.fn() });
    return (
      <form ref={form.formRef} onSubmit={form.handleSubmit} data-testid="qna-form">
        <input type="hidden" name="thread_id" value={THREAD.id} />
        <input name="content" aria-label="message" defaultValue="hello" />
        <button type="submit">send</button>
        <output data-testid="count">{messages.length}</output>
        {form.submitError && <p role="alert">{form.submitError}</p>}
      </form>
    );
  }

  it('403 REQUIRED_AGREEMENT 이면 동의 화면으로 가고 실패 문구를 띄우지 않는다', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(403, REQUIRED));
    vi.stubGlobal('fetch', fetchMock);
    render(<Harness />);
    fireEvent.submit(screen.getByTestId('qna-form'));
    await waitFor(() => expect(redirectMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('503 REQUIRED_AGREEMENT_UNAVAILABLE 은 이동하지 않고 서버의 영어 원문 대신 번역된 일시 오류 문구를 보여 준다', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(503, UNAVAILABLE)));
    render(<Harness />);
    fireEvent.submit(screen.getByTestId('qna-form'));
    expect((await screen.findByRole('alert')).textContent).toBe('required_agreement_error_unavailable');
    expect(screen.queryByText('Could not check.')).toBeNull();
    expect(redirectMock).not.toHaveBeenCalled();
  });
});

describe('CandyHistoryClient (재화 내역)', () => {
  it('403 REQUIRED_AGREEMENT 이면 동의 화면으로 가고 오류 문구를 띄우지 않는다', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(403, REQUIRED)));
    render(<CandyHistoryClient />);
    await waitFor(() => expect(redirectMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Required agreement is missing.')).toBeNull();
  });

  it('503 REQUIRED_AGREEMENT_UNAVAILABLE 은 이동하지 않고 서버의 영어 원문 대신 번역된 일시 오류 문구를 보여 준다', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(503, UNAVAILABLE)));
    render(<CandyHistoryClient />);
    expect(await screen.findByText('required_agreement_error_unavailable')).toBeTruthy();
    expect(screen.queryByText('Could not check.')).toBeNull();
    expect(redirectMock).not.toHaveBeenCalled();
  });
});
