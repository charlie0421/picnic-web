/**
 * PICNIC-3353 심사 계정 결제 시작(PortOneReviewWindow)의 서버 액션 거절 처리.
 *
 * 서버 액션은 페이지 주소로 가는 POST 라, 동의 전 회원에게는 미들웨어가 액션 실행 전에 JSON 403 으로 답한다.
 * Next 클라이언트는 이를 일반 오류로 던진다(openReviewWindow 거절). 화면은 동의 상태를 다시 읽어
 * 동의 전이면 동의 화면으로 한 번 가고, 평소 실패 문구를 띄우지 않는다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const openReviewWindow = vi.fn();
const readBrowserIdentity = vi.fn();
const rpc = vi.fn();
const assign = vi.fn();

vi.mock('@/lib/payment/portone-hosted/review-window', () => ({
  openReviewWindow: (...args: unknown[]) => openReviewWindow(...args),
}));
vi.mock('@/lib/payment/portone', () => ({ portOneService: { initialize: vi.fn(async () => true) } }));
vi.mock('@/lib/required-agreement/browser-identity', () => ({
  readBrowserIdentity: (...args: unknown[]) => readBrowserIdentity(...args),
}));
vi.mock('@/lib/required-agreement/browser-transport', () => ({
  browserAgreementTransport: { rpc: (...args: unknown[]) => rpc(...args) },
}));

import { PortOneReviewWindow } from '@/components/client/star-candy/PortOneReviewWindow';

const IDENTITY = { key: 'user-1:s1', userId: 'user-1', accessToken: 'token-1', sessionId: 's1', email: null };
const T = '2026-12-01T00:00:00Z';
let requestPayment: ReturnType<typeof vi.fn>;

function renderWindow() {
  render(<PortOneReviewWindow productId="STAR_100" preview={{ name: 'Star 100', amount: 1000 }} language="ko"
    t={(key) => key} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: /TEST/ }));
}

beforeEach(() => {
  vi.clearAllMocks();
  requestPayment = vi.fn();
  (window as unknown as { PortOne: unknown }).PortOne = { requestPayment };
  vi.stubGlobal('location', { pathname: '/ko/star-candy', search: '', origin: 'http://localhost', assign });
  readBrowserIdentity.mockResolvedValue(IDENTITY);
  openReviewWindow.mockRejectedValue(new Error('An unexpected response was received from the server.'));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PortOneReviewWindow — 서버 액션 거절', () => {
  it('동의 전(required)이면 동의 화면으로 한 번 가고 평소 실패 문구를 띄우지 않는다', async () => {
    rpc.mockResolvedValue({ data: { user_id: 'user-1', agreed: false, terms: null, privacy: null }, error: null });
    renderWindow();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(assign).toHaveBeenCalledWith('/ko/required-agreement?returnTo=%2Fko%2Fstar-candy');
    // 처리 중 표시가 끝나 대화상자가 다시 그려진 뒤에도 실패 문구가 없어야 한다.
    await screen.findByRole('checkbox');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(requestPayment).not.toHaveBeenCalled();
  });

  it('동의 상태를 읽지 못하면 이동하지 않고 일시 오류(실패 문구)를 보여 준다', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '40001' } });
    renderWindow();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
  });

  it('동의한 회원이면 기존처럼 평소 실패 문구를 보여 준다', async () => {
    rpc.mockResolvedValue({ data: { user_id: 'user-1', agreed: true, terms: T, privacy: T }, error: null });
    renderWindow();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
  });
});
