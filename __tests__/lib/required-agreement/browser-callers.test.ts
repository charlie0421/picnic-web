/**
 * PICNIC-3353 회원 API 의 브라우저 공용 요청 함수.
 *
 * 403 REQUIRED_AGREEMENT 를 받으면 동의 화면으로 한 번 가고 RequiredAgreementRedirect 로 멈춘다.
 * 요청을 다시 보내지 않는다. 503 REQUIRED_AGREEMENT_UNAVAILABLE 은 평소의 일시 오류로 다룬다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const redirectMock = vi.fn();
vi.mock('@/lib/required-agreement/handle-required-agreement', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/required-agreement/handle-required-agreement')>()),
  redirectToRequiredAgreement: (...args: unknown[]) => redirectMock(...args),
}));

import { RequiredAgreementRedirect } from '@/lib/required-agreement/handle-required-agreement';
import { jsonFetcher } from '@/lib/wallet/json-fetcher';
import { walletSummaryFetcher } from '@/hooks/useWalletSummary';
import { payPalService } from '@/lib/payment/paypal';
import { HostedUnavailable, readHostedCheckout, readHostedQuote, type HostedQuote } from '@/lib/payment/portone-hosted-browser';

const ORDER = '22222222-2222-4222-8222-222222222222';
const REQUEST = '88888888-8888-4888-8888-888888888888';
const FUTURE = new Date(Date.now() + 600_000).toISOString();
const QUOTE: HostedQuote = { orderId: ORDER, name: '별사탕 100', amount: 1000, expiresAt: FUTURE, environment: 'LIVE' };
const ORDER_INPUT = { productId: 'STAR_100', provider: 'portone' as const, billingCountry: 'KR', requestId: REQUEST, acceptedPolicyVersion: 'p1' };

const REQUIRED = { success: false, error: 'Required agreement is missing.', code: 'REQUIRED_AGREEMENT' };
const UNAVAILABLE = { success: false, error: 'Could not check.', code: 'REQUIRED_AGREEMENT_UNAVAILABLE', retryable: true };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  redirectMock.mockReset();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('jsonFetcher (소멸 예정 안내 화면)', () => {
  it('403 REQUIRED_AGREEMENT 이면 동의 화면으로 가고 RequiredAgreementRedirect 로 멈춘다', async () => {
    fetchMock.mockResolvedValue(json(REQUIRED, 403));
    await expect(jsonFetcher('/api/user/wallet')).rejects.toBeInstanceOf(RequiredAgreementRedirect);
    expect(redirectMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('503 REQUIRED_AGREEMENT_UNAVAILABLE 은 이동하지 않고 기존처럼 실패한다', async () => {
    fetchMock.mockResolvedValue(json(UNAVAILABLE, 503));
    await expect(jsonFetcher('/api/user/wallet')).rejects.toThrow('Could not check.');
    expect(redirectMock).not.toHaveBeenCalled();
  });
});

describe('walletSummaryFetcher (잔액 상자)', () => {
  it('403 REQUIRED_AGREEMENT 이면 동의 화면으로 가고 본문을 그대로 돌려준다(잔액은 비어 있다)', async () => {
    fetchMock.mockResolvedValue(json(REQUIRED, 403));
    await expect(walletSummaryFetcher('/api/user/wallet')).resolves.toEqual(REQUIRED);
    expect(redirectMock).toHaveBeenCalledTimes(1);
  });

  it('동의한 회원은 이동하지 않는다', async () => {
    const body = { success: true, wallet: { star: '1' } };
    fetchMock.mockResolvedValue(json(body));
    await expect(walletSummaryFetcher('/api/user/wallet')).resolves.toEqual(body);
    expect(redirectMock).not.toHaveBeenCalled();
  });
});

describe('payPalService.createOrder (결제 시작)', () => {
  const order = { productId: 'STAR_100', productName: 'Star 100', amount: 1, starCandy: 100, bonusAmount: 0, userId: 'u', userEmail: '' };

  it('403 REQUIRED_AGREEMENT 이면 동의 화면으로 가고 주문을 다시 만들지 않는다', async () => {
    fetchMock.mockResolvedValue(json(REQUIRED, 403));
    await expect(payPalService.createOrder(order)).rejects.toBeInstanceOf(RequiredAgreementRedirect);
    expect(redirectMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('503 REQUIRED_AGREEMENT_UNAVAILABLE 은 이동하지 않고 기존 실패로 끝난다', async () => {
    fetchMock.mockResolvedValue(json(UNAVAILABLE, 503));
    const failure = payPalService.createOrder(order);
    await expect(failure).rejects.toThrow();
    await expect(failure).rejects.not.toBeInstanceOf(RequiredAgreementRedirect);
    expect(redirectMock).not.toHaveBeenCalled();
  });
});

describe('PortOne 호스티드 결제 시작', () => {
  it('주문 생성이 403 REQUIRED_AGREEMENT 이면 동의 화면으로 가고 멈춘다', async () => {
    fetchMock.mockResolvedValue(json(REQUIRED, 403));
    await expect(readHostedQuote(ORDER_INPUT)).rejects.toBeInstanceOf(RequiredAgreementRedirect);
    expect(redirectMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('결제창 설정 조회가 403 REQUIRED_AGREEMENT 이면 동의 화면으로 가고 멈춘다', async () => {
    fetchMock.mockResolvedValue(json(REQUIRED, 403));
    await expect(readHostedCheckout(QUOTE, 'STAR_100')).rejects.toBeInstanceOf(RequiredAgreementRedirect);
    expect(redirectMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('503 REQUIRED_AGREEMENT_UNAVAILABLE 은 이동하지 않고 "잠시 후 다시" 상태(HostedUnavailable)다', async () => {
    fetchMock.mockResolvedValue(json(UNAVAILABLE, 503));
    await expect(readHostedQuote(ORDER_INPUT)).rejects.toBeInstanceOf(HostedUnavailable);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('결제창 설정 조회의 503 REQUIRED_AGREEMENT_UNAVAILABLE 도 HostedUnavailable 이다', async () => {
    fetchMock.mockResolvedValue(json(UNAVAILABLE, 503));
    await expect(readHostedCheckout(QUOTE, 'STAR_100')).rejects.toBeInstanceOf(HostedUnavailable);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('다른 403 은 기존처럼 거절된다', async () => {
    fetchMock.mockResolvedValue(json({ error: 'WEB_PAYMENT_NOT_AVAILABLE' }, 403));
    await expect(readHostedQuote(ORDER_INPUT)).rejects.toBeInstanceOf(HostedUnavailable);
    fetchMock.mockResolvedValue(json({ code: 'ACCOUNT_INACTIVE' }, 403));
    await expect(readHostedCheckout(QUOTE, 'STAR_100')).rejects.toThrow('REQUEST_REFUSED');
    expect(redirectMock).not.toHaveBeenCalled();
  });
});
