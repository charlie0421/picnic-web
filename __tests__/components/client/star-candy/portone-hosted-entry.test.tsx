import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';

const KOREA = { country: 'South Korea', countryCode: 'KR', isKorea: true, ip: '0.0.0.0', source: 'ip-service' as const };
vi.mock('@/stores/languageStore', () => ({ useLanguageStore: () => ({ t: (key: string) => key, currentLanguage: 'ko' }) }));
vi.mock('framer-motion', () => ({ motion: {
  button: ({ children, whileHover: _h, whileTap: _t, ...props }: any) => <button {...props}>{children}</button>,
  div: ({ children, initial: _i, animate: _a, transition: _r, ...props }: any) => <div {...props}>{children}</div>,
} }));
const legacy = vi.hoisted(() => ({ requestPaymentAuto: vi.fn(), verifyPayment: vi.fn() }));
vi.mock('@/lib/payment/portone', () => ({ portOneService: legacy }));
const paypal = vi.hoisted(() => ({ initialize: vi.fn(async () => true),
  createOrder: vi.fn(async () => 'paypal-order'), getPayPal: vi.fn(() => ({ Buttons: vi.fn() })),
  captureOrder: vi.fn(async () => ({ success: false })) }));
vi.mock('@/lib/payment/paypal', () => ({ payPalService: paypal }));
vi.mock('@/utils/ip-detection', async importOriginal => ({
  ...(await importOriginal<typeof import('@/utils/ip-detection')>()), detectUserLocation: vi.fn(async () => KOREA) }));

const product = { id: 'STAR_100', web_price_krw: 1000, web_price_usd: 1 } as any;
function hookParams(selectedPaymentMethod: 'portone' | 'paypal') {
  return { user: { id: 'u1' } as any, selectedPaymentMethod, processingProductId: null, setPendingPaymentId: vi.fn(),
    setStoredPaymentId: vi.fn(), router: { push: vi.fn() } as any, pathname: '/ko/star-candy', currentLanguage: 'ko',
    showLoginRequired: vi.fn() as any, t: (key: string) => key, ensureActiveMembership: async () => false };
}
beforeEach(() => { vi.clearAllMocks(); vi.resetModules(); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('star-candy PortOne entry with hosted checkout enabled', () => {
  beforeEach(() => vi.stubEnv('NEXT_PUBLIC_PORTONE_HOSTED_CHECKOUT_ENABLED', 'true'));
  it('offers one PortOne choice and selects it for Korea, without a PICNIC method picker', async () => {
    const { PaymentMethodSelector } = await import('@/components/client/star-candy/PaymentMethodSelector');
    const onMethodChange = vi.fn();
    render(<PaymentMethodSelector onMethodChange={onMethodChange} />);
    await waitFor(() => expect(onMethodChange).toHaveBeenLastCalledWith('portone'));
    expect(screen.getByText('Port One')).toBeTruthy();
    expect(screen.queryByText(/카드|계좌|가상계좌|휴대폰|CARD|TRANSFER/)).toBeNull();
  });
  it('opens the order-bound hosted checkout, never PayPal or the legacy verify flow', async () => {
    const { usePaymentHandlers } = await import('@/components/client/star-candy/usePaymentHandlers');
    const { result } = renderHook(() => usePaymentHandlers(hookParams('portone')));
    expect(result.current.getCurrentCurrency()).toBe('KRW');
    await act(async () => { await result.current.handlePurchase(product); });
    expect(result.current.portOneHostedProductId).toBe('STAR_100');
    expect(paypal.createOrder).not.toHaveBeenCalled();
    expect(legacy.requestPaymentAuto).not.toHaveBeenCalled(); expect(legacy.verifyPayment).not.toHaveBeenCalled();
    act(() => result.current.closePortOneHostedCheckout());
    expect(result.current.portOneHostedProductId).toBeNull();
  });
  it('uses the existing PayPal order, popup and capture for a PayPal selection', async () => {
    vi.useFakeTimers();
    const popup = { closed: false, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    const { usePaymentHandlers } = await import('@/components/client/star-candy/usePaymentHandlers');
    const { result } = renderHook(() => usePaymentHandlers(hookParams('paypal')));
    await act(async () => { await result.current.handlePurchase(product); });
    expect(paypal.createOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ productId: 'STAR_100', amount: 1 }));
    expect(open).toHaveBeenCalledWith(expect.stringContaining('/checkoutnow?token=paypal-order'), 'paypal_checkout', expect.any(String));
    popup.closed = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(paypal.captureOrder).toHaveBeenCalledExactlyOnceWith('paypal-order');
    expect(result.current.portOneHostedProductId).toBeNull();
  });
});

describe('star-candy PortOne entry by default', () => {
  it('keeps the ordinary PayPal flow while the hosted flag is unset', async () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'open').mockReturnValue(null);
    const { usePaymentHandlers } = await import('@/components/client/star-candy/usePaymentHandlers');
    const { result } = renderHook(() => usePaymentHandlers(hookParams('portone')));
    await act(async () => { await result.current.handlePurchase(product); });
    expect(result.current.portOneHostedProductId).toBeNull();
    expect(paypal.createOrder).toHaveBeenCalledTimes(1);
    expect(legacy.requestPaymentAuto).not.toHaveBeenCalled();
  });
});
