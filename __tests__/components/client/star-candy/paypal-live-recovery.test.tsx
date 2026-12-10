import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PayPalCheckout } from '@/components/client/star-candy/PayPalCheckout';

vi.mock('@/components/ui/Dialog', () => ({
  Dialog: Object.assign(({ children }: { children: React.ReactNode }) => <div>{children}</div>, {
    Content: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  }),
}));

const orderId = 'decc5ea0-6c2b-4b08-8cd9-a6709a5e217f';
const userId = 'd7267ab1-ebf3-4a90-8abc-52fc608f78ea';
const key = 'web-paypal-live-checkout-v1:' + userId;

function savedAttempt(expiresAt: string) {
  sessionStorage.setItem(key, JSON.stringify({
    input: { productId: 'STAR100', billingCountry: 'US', requestId: orderId, acceptedPolicyVersion: 'policy-1' },
    quote: { orderId, environment: 'LIVE', productName: 'Saved candy', amountMinor: '123', expiresAt },
    captureAttempted: true,
  }));
}

function response(state: string, fields = {}) {
  return Response.json({ contractVersion: 'web-payment-charge.v1', orderId, state, newOrderAllowed: false, ...fields });
}

function openCheckout() {
  render(<PayPalCheckout userId={userId} productId="STAR100" language="en" t={key => key} onClose={vi.fn()}
    liveCheckout={{ clientId: 'fixture-live-client', policyVersion: 'policy-1' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'label_payment_status' }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

it('releases an old attempted order only after the server confirms no submission or intake', async () => {
  savedAttempt(new Date(Date.now() - 120_000).toISOString());
  const fetcher = vi.fn(async () => response('STATUS', {
    paymentState: 'NOT_SUBMITTED', settlementState: 'NOT_INTAKE', reviewRequired: false,
  }));
  vi.stubGlobal('fetch', fetcher);
  openCheckout();
  await waitFor(() => expect(sessionStorage.getItem(key)).toBeNull());
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Billing country (two letters)')).toBeEnabled();
});

it('keeps a recently expired attempt while a capture may still be finishing', async () => {
  savedAttempt(new Date(Date.now() - 30_000).toISOString());
  const fetcher = vi.fn(async () => response('STATUS', {
    paymentState: 'NOT_SUBMITTED', settlementState: 'NOT_INTAKE', reviewRequired: false,
  }));
  vi.stubGlobal('fetch', fetcher);
  openCheckout();
  await waitFor(() => expect(screen.getByRole('button', { name: 'label_payment_status' })).toBeEnabled());
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(sessionStorage.getItem(key)).not.toBeNull();
  expect(screen.queryByLabelText('Billing country (two letters)')).toBeNull();
});

it('keeps a pending submission for review and displays a terminal provider result after reconciliation', async () => {
  savedAttempt(new Date(Date.now() - 120_000).toISOString());
  const fetcher = vi.fn(async (url: string) => url.endsWith('/reconcile')
    ? response('CAPTURE_FAILED')
    : response('STATUS', {
      paymentState: 'SUBMISSION_UNKNOWN', settlementState: 'NOT_INTAKE', reviewRequired: false,
    }));
  vi.stubGlobal('fetch', fetcher);
  openCheckout();
  expect(await screen.findByRole('alert')).toHaveTextContent('payment_error_occurred');
  expect(fetcher.mock.calls.map(([url]) => url.split('/').at(-1))).toEqual(['status', 'reconcile', 'status']);
  expect(sessionStorage.getItem(key)).not.toBeNull();
});
