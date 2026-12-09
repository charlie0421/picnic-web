import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

// Real presenter, handlers and PayPal dialog. Auth, the PayPal SDK, layout chrome and the network are fakes.
// payPalSandboxActorId is the authenticated actor selected by the server; the browser never decides it.
const MEMBER = '11111111-1111-4111-8111-111111111111';
const mocks = vi.hoisted(() => ({ auth: { user: null as null | { id: string }, userProfile: null as null | Record<string, boolean>,
  isInitialized: true }, showLoginRequired: vi.fn(async () => false), withdrawn: vi.fn(async () => false) }));
vi.mock('@/stores/languageStore', () => ({ useLanguageStore: () => ({ t: (key: string) => key, currentLanguage: 'en' }) }));
vi.mock('@/lib/supabase/auth-provider', () => ({ useAuth: () => ({ ...mocks.auth, loadUserProfile: vi.fn() }) }));
vi.mock('@/components/ui/Dialog', () => {
  const Dialog = function MockDialog({ isOpen, title, children }: any) {
    return isOpen ? <section role="dialog" aria-label={title}>{children}</section> : null;
  };
  Dialog.Content = function MockDialogContent({ children }: any) { return <div>{children}</div>; };
  return { Dialog, useLoginRequired: () => vi.fn(), useDialog: () => ({ showLoginRequired: mocks.showLoginRequired, showDialog: vi.fn() }) };
});
vi.mock('@/hooks/useWithdrawalGuard', () => ({ useWithdrawalGuard: () => mocks.withdrawn }));
vi.mock('@/components/common/StarCandyBalanceBox', () => ({ __esModule: true, default: () => <div /> }));
vi.mock('@/components/client/star-candy/PaymentMethodSelector', () => ({ PaymentMethodSelector: () => <div /> }));
vi.mock('@/components/client/star-candy/usePaymentPolling', () => ({ usePaymentPolling: () => ({ pendingPaymentId: null,
  setPendingPaymentId: vi.fn(), isVerifying: false, balanceBoxKey: 0, setStoredPaymentId: vi.fn() }) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/en/star-candy', useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('next/image', () => ({ __esModule: true, default: ({ alt }: any) => <span aria-label={alt} /> }));
vi.mock('framer-motion', () => ({ motion: {
  div: ({ children, initial: _i, animate: _a, transition: _r, ...props }: any) => <div {...props}>{children}</div>,
} }));
vi.mock('@paypal/paypal-js', () => ({ loadScript: vi.fn() }));
vi.mock('@/lib/payment/portone-hosted/review-window', () => ({ openReviewWindow: vi.fn() }));

const products = [{ id: 'STAR_100', star_candy: 100, web_price_krw: 1000, web_price_usd: 1, product_name: 'Star 100',
  web_bonus_amount: 0, web_description: null, web_display_order: 1 }] as any[];

async function renderPresenter(props: { payPalSandboxActorId?: string; payPalSandboxOnly?: boolean; reviewerId?: string } = {}) {
  const { StarCandyProductsPresenter } = await import('@/components/client/star-candy/StarCandyProductsPresenter');
  render(<StarCandyProductsPresenter products={products} error={null} {...props} />);
  return screen.getByText<HTMLButtonElement>('star_candy_purchase', { selector: 'button' });
}

beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks(); sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  vi.stubEnv('NEXT_PUBLIC_PAYPAL_ENV', 'sandbox');
  vi.stubEnv('NEXT_PUBLIC_PAYPAL_CLIENT_ID', 'synthetic-sandbox-client');
  vi.stubEnv('NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION', 'policy-1');
  mocks.withdrawn.mockResolvedValue(false); mocks.showLoginRequired.mockResolvedValue(false);
  mocks.auth.user = { id: MEMBER }; mocks.auth.userProfile = { is_admin: false, is_super_admin: false };
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('overseas PayPal SANDBOX purchase for ordinary members', () => {
  it('opens the PayPal dialog for an ordinary member inside the server scope', async () => {
    const purchase = await renderPresenter({ payPalSandboxActorId: MEMBER, payPalSandboxOnly: true });
    expect(purchase).toBeEnabled();
    fireEvent.click(purchase);
    expect(await screen.findByRole('dialog', { name: 'PayPal' })).toBeInTheDocument();
    // The country starts empty: nothing is taken from the page language. No order exists before consent.
    expect(screen.getByLabelText('Billing country (two letters)')).toHaveValue('');
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith('/api/payment'))).toEqual([]);
  });

  it('keeps the ordinary purchase closed by default', async () => {
    expect(await renderPresenter()).toBeDisabled();
  });

  it.each([
    ['the production SDK', 'NEXT_PUBLIC_PAYPAL_ENV', 'production'],
    ['no public app', 'NEXT_PUBLIC_PAYPAL_CLIENT_ID', ''],
    ['a blank policy', 'NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION', '  '],
  ])('keeps the ordinary purchase closed with %s', async (_label, key, value) => {
    vi.stubEnv(key, value);
    expect(await renderPresenter({ payPalSandboxActorId: MEMBER, payPalSandboxOnly: true })).toBeDisabled();
  });

  it('keeps the review account out of PayPal inside the scope', async () => {
    expect(await renderPresenter({ payPalSandboxActorId: MEMBER, payPalSandboxOnly: true, reviewerId: MEMBER })).toBeDisabled();
  });

  it('keeps administrator purchase unchanged outside the scope', async () => {
    mocks.auth.userProfile = { is_admin: true, is_super_admin: false };
    const purchase = await renderPresenter();
    expect(purchase).toBeEnabled();
    fireEvent.click(purchase);
    expect(await screen.findByRole('dialog', { name: 'PayPal' })).toBeInTheDocument();
  });

  it.each([null, '22222222-2222-4222-8222-222222222222'])('ignores stale server props for session %s', async (id) => {
    mocks.auth.user = id ? { id } : null;
    mocks.auth.userProfile = id ? { is_admin: true, is_super_admin: false } : null;
    const purchase = await renderPresenter({ payPalSandboxActorId: MEMBER, payPalSandboxOnly: true });
    expect(purchase).toBeDisabled();
    expect(screen.queryByRole('dialog', { name: 'PayPal' })).not.toBeInTheDocument();
  });
});
