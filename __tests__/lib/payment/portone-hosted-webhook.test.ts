// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { after } from 'next/server';
import { handlePortOneHostedWebhook, verifyPortOneHostedWebhook } from '@/lib/payment/portone-hosted/webhook';
import { logSafeWarn } from '@/utils/log-safe-error';

vi.mock('next/server', async importOriginal => ({
  ...await importOriginal<typeof import('next/server')>(),
  after: vi.fn(),
}));
vi.mock('@/utils/log-safe-error', async importOriginal => ({
  ...await importOriginal<typeof import('@/utils/log-safe-error')>(),
  logSafeWarn: vi.fn(),
}));

const PAYMENT = 'web_33333333-3333-4333-8333-333333333333';
const ORDER = '22222222-2222-4222-8222-222222222222';
const headers = new Headers({ 'webhook-id': 'delivery-1' });
const body = (type: string, paymentId = PAYMENT, storeId = 'store-1') =>
  JSON.stringify({ type, timestamp: '2026-11-25T00:00:00Z', data: { paymentId, storeId, transactionId: 'tx-hosted' } });
const receipt = (outcome: 'ACCEPTED' | 'IGNORED', reasonCode: string | null = null) => ({ outcome, reasonCode, replayed: false, orderId: outcome === 'ACCEPTED' ? ORDER : null });
function options(environment: 'TEST' | 'LIVE' | null, result: unknown = receipt('ACCEPTED')) {
  return { verify: vi.fn(async () => environment), receive: vi.fn(async () => result) };
}

describe('PortOne hosted signed webhook', () => {
  it('isolates review notifications from legacy capture and wallet recovery', async () => {
    const id = PAYMENT.replace('web_', 'web_r_').replaceAll('-', '');
    for (const [type, signature, status] of [
      ['Transaction.Ready', 'TEST', 200], ['Transaction.Failed', 'TEST', 200],
      ['Transaction.Confirm', 'TEST', 409], ['Transaction.Paid', 'TEST', 409],
      ['Transaction.Ready', 'LIVE', 409], ['Transaction.Ready', null, 401],
    ] as const) {
      const o = options(signature);
      expect((await handlePortOneHostedWebhook(body(type, id), headers, o))?.status).toBe(status);
      expect(o.receive).not.toHaveBeenCalled();
      expect(after).not.toHaveBeenCalled();
    }
  });

  it('refuses a hosted Transaction.Confirm authorization request before verification or any generic acknowledgement', async () => {
    for (const environment of ['TEST', 'LIVE', null] as const) {
      const o = options(environment);
      const response = await handlePortOneHostedWebhook(body('Transaction.Confirm'), headers, o);
      expect(response?.status).toBe(409);
      expect(o.verify).not.toHaveBeenCalled(); expect(o.receive).not.toHaveBeenCalled();
    }
  });
  it('leaves legacy payment ids, unparsable bodies and deliveries no hosted secret verifies to the existing handler', async () => {
    let o = options('LIVE');
    expect(await handlePortOneHostedWebhook(body('Transaction.Paid', 'PAY_123'), headers, o)).toBeNull();
    expect(await handlePortOneHostedWebhook('not json', headers, o)).toBeNull();
    expect(o.receive).not.toHaveBeenCalled();
    o = options(null);
    expect(await handlePortOneHostedWebhook(body('Transaction.Paid'), headers, o)).toBeNull();
    expect(o.verify).toHaveBeenCalledWith(body('Transaction.Paid'), headers, 'store-1');
    expect(o.receive).not.toHaveBeenCalled();
  });
  it.each([
    ['Transaction.Ready', 'TRANSACTION_READY'], ['Transaction.PayPending', 'TRANSACTION_PAY_PENDING'],
    ['Transaction.VirtualAccountIssued', 'TRANSACTION_VIRTUAL_ACCOUNT_ISSUED'], ['Transaction.Paid', 'TRANSACTION_PAID'],
    ['Transaction.Failed', 'TRANSACTION_FAILED'], ['Transaction.PartialCancelled', 'TRANSACTION_PARTIAL_CANCELLED'],
    ['Transaction.Cancelled', 'TRANSACTION_CANCELLED'], ['Transaction.CancelPending', 'TRANSACTION_CANCEL_PENDING'],
    ['Transaction.DisputeCreated', 'OTHER'], ['Transaction.DisputeResolved', 'OTHER'],
  ])('submits %s as a durable unverified hint in the verified environment', async (type, eventType) => {
    for (const environment of ['TEST', 'LIVE'] as const) {
      const o = options(environment);
      const response = await handlePortOneHostedWebhook(body(type), headers, o);
      expect(response?.status).toBe(200);
      expect(o.receive).toHaveBeenCalledExactlyOnceWith({ contract_version: 'web-payment-portone-hosted-event.v1', source: 'WEBHOOK',
        environment, store_id: 'store-1', payment_id: PAYMENT, delivery_id: 'delivery-1', event_type: eventType });
    }
  });
  it('acknowledges only a definitive receipt and never treats it as payment proof', async () => {
    for (const reason of ['SCOPE_MISMATCH', 'NOT_OWNER', 'DELIVERY_CONFLICT']) {
      const response = await handlePortOneHostedWebhook(body('Transaction.Paid'), headers, options('LIVE', receipt('IGNORED', reason)));
      expect(response?.status).toBe(200);
      expect(await response?.json()).toEqual({ received: true });
    }
    // A local TEST drill can share the store secret. Its web_ orders are not hosted orders and keep their own path.
    expect(await handlePortOneHostedWebhook(body('Transaction.Paid'), headers, options('TEST', receipt('IGNORED', 'UNKNOWN_PAYMENT')))).toBeNull();
  });
  it('asks PortOne to retry when the receipt RPC is unavailable or the environment is ambiguous', async () => {
    const failing = await handlePortOneHostedWebhook(body('Transaction.Paid'), headers,
      { verify: vi.fn(async () => 'LIVE' as const), receive: vi.fn(async () => { throw new Error('api-secret'); }) });
    expect(failing?.status).toBe(503);
    expect(await failing?.text()).not.toContain('api-secret');
    expect((await handlePortOneHostedWebhook(body('Transaction.Paid'), headers,
      { verify: vi.fn(async () => 'AMBIGUOUS' as const), receive: vi.fn() }))?.status).toBe(503);
  });
  it('rejects malformed hosted deliveries and unknown authorizing-capable types', async () => {
    const o = options('LIVE');
    // Without a canonical id and store there is no environment binding; the existing handler keeps its own checks.
    expect(await handlePortOneHostedWebhook(body('Transaction.Paid', 'web_not-a-uuid'), headers, o)).toBeNull();
    expect(await handlePortOneHostedWebhook(body('Transaction.Paid', PAYMENT, 'bad store'), headers, o)).toBeNull();
    expect(o.verify).not.toHaveBeenCalled();
    expect((await handlePortOneHostedWebhook(body('Transaction.Paid'), new Headers(), o))?.status).toBe(400);
    expect((await handlePortOneHostedWebhook(body('Transaction.SomethingNew'), headers, o))?.status).toBe(503);
    expect(o.receive).not.toHaveBeenCalled();
  });
});

describe('hosted webhook environment binding', () => {
  const verified = vi.fn();
  const channels = { environmentsForStore: (store: string) => (store === 'store-1' ? ['TEST', 'LIVE'] as const : []) };
  it('binds the environment by store and the single secret that verifies, never by guessing', async () => {
    const verify = vi.fn(async (secret: string) => { verified(secret); if (secret !== 'live-secret') throw new Error('invalid'); });
    const env = { PORTONE_HOSTED_WEBHOOK_SECRET__TEST: 'test-secret', PORTONE_HOSTED_WEBHOOK_SECRET__LIVE: 'live-secret' };
    expect(await verifyPortOneHostedWebhook('{}', headers, 'store-1', { channels, env, verify })).toBe('LIVE');
    expect(await verifyPortOneHostedWebhook('{}', headers, 'store-2', { channels, env, verify })).toBeNull();
    expect(await verifyPortOneHostedWebhook('{}', headers, 'store-1', { channels, env: {}, verify })).toBeNull();
    const both = vi.fn(async () => undefined);
    expect(await verifyPortOneHostedWebhook('{}', headers, 'store-1', { channels, env, verify: both })).toBe('AMBIGUOUS');
  });
});

it.each([
  ['replay', 'TEST', 'TEST', 'Transaction.Paid', { ...receipt('ACCEPTED'), replayed: true }],
  ['another environment', 'LIVE', 'TEST', 'Transaction.Paid', receipt('ACCEPTED')],
  ['unconfigured', 'TEST', undefined, 'Transaction.Paid', receipt('ACCEPTED')],
  ['non-Paid notification', 'TEST', 'TEST', 'Transaction.Ready', receipt('ACCEPTED')],
  ['ignored notification', 'TEST', 'TEST', 'Transaction.Paid', receipt('IGNORED', 'SCOPE_MISMATCH')],
] as const)('acknowledges %s without calling the worker', async (_name, signedEnvironment, configuredEnvironment, type, result) => {
  vi.stubEnv('PORTONE_HOSTED_WAKE_ENVIRONMENT', configuredEnvironment);
  vi.stubEnv('PORTONE_HOSTED_WAKE_SECRET', 'synthetic-portone-wake');
  const workerFetch = vi.fn();
  vi.stubGlobal('fetch', workerFetch);
  vi.mocked(after).mockClear();
  try {
    const o = options(signedEnvironment, result);
    const response = await handlePortOneHostedWebhook(body(type), headers, o);
    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ received: true });
    expect(o.receive).toHaveBeenCalledTimes(1);
    expect(vi.mocked(after)).not.toHaveBeenCalled();
    expect(workerFetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

describe('durable acknowledgement when the recovery wake is unavailable', () => {
  const deferred = vi.mocked(after);
  const workerFetch = vi.fn();
  const warning = vi.mocked(logSafeWarn);
  const paid = body('Transaction.Paid');
  const warningCode = 'payment.portone.webhook.recovery.failed';

  beforeEach(() => {
    vi.stubEnv('PORTONE_HOSTED_WAKE_ENVIRONMENT', 'TEST');
    vi.stubEnv('PORTONE_HOSTED_WAKE_SECRET', 'synthetic-portone-wake');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://isolated-project.supabase.co');
    vi.stubGlobal('fetch', workerFetch);
    deferred.mockReset();
    workerFetch.mockReset();
    warning.mockClear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('keeps the receipt acknowledged when after throws', async () => {
    deferred.mockImplementationOnce(() => { throw new Error('after unavailable'); });
    const response = await handlePortOneHostedWebhook(paid, headers, options('TEST'));
    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ received: true });
    expect(workerFetch).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledExactlyOnceWith(warningCode, undefined);
  });

  it.each([undefined, 401, 503])('keeps the receipt acknowledged on worker failure %s', async status => {
    if (status) workerFetch.mockResolvedValueOnce(new Response('private response', { status }));
    else workerFetch.mockRejectedValueOnce(new Error('private failure'));
    const response = await handlePortOneHostedWebhook(paid, headers, options('TEST'));
    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ received: true });
    const callback = deferred.mock.calls[0]?.[0];
    if (typeof callback !== 'function') throw new Error('Expected a deferred callback');
    await expect(callback()).resolves.toBeUndefined();
    expect(workerFetch).toHaveBeenCalledTimes(1);
    if (status) expect(warning).toHaveBeenCalledExactlyOnceWith(warningCode, undefined, { httpStatus: status });
    else expect(warning).toHaveBeenCalledExactlyOnceWith(warningCode, undefined);
  });

  it.each([undefined, 'http://isolated-project.supabase.co'])('does not send the key to an invalid Supabase URL %s', async url => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', url);
    expect((await handlePortOneHostedWebhook(paid, headers, options('TEST')))?.status).toBe(200);
    const callback = deferred.mock.calls[0]?.[0];
    if (typeof callback !== 'function') throw new Error('Expected a deferred callback');
    await expect(callback()).resolves.toBeUndefined();
    expect(workerFetch).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledExactlyOnceWith(warningCode, undefined);
  });

  it('does not schedule recovery when the durable receipt fails', async () => {
    const o = options('TEST');
    o.receive.mockRejectedValueOnce(new Error('receipt unavailable'));
    expect((await handlePortOneHostedWebhook(paid, headers, o))?.status).toBe(503);
    expect(deferred).not.toHaveBeenCalled();
  });

  it('does not schedule recovery for an accepted receipt without an order', async () => {
    expect((await handlePortOneHostedWebhook(paid, headers, options('TEST', { ...receipt('ACCEPTED'), orderId: null })))?.status).toBe(200);
    expect(deferred).not.toHaveBeenCalled();
  });

  it('does not schedule recovery when the wake key is unset', async () => {
    vi.stubEnv('PORTONE_HOSTED_WAKE_SECRET', undefined);
    expect((await handlePortOneHostedWebhook(paid, headers, options('TEST')))?.status).toBe(200);
    expect(deferred).not.toHaveBeenCalled();
  });
});

it.each(['TEST', 'LIVE'] as const)('acknowledges a durable %s Paid notification and calls the worker once with the dedicated key', async environment => {
  vi.stubEnv('PORTONE_HOSTED_WAKE_ENVIRONMENT', environment);
  vi.stubEnv('PORTONE_HOSTED_WAKE_SECRET', 'synthetic-portone-wake');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://isolated-project.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'unrelated-service-role');
  const workerFetch = vi.fn(async () => new Response(null, { status: 200 }));
  vi.stubGlobal('fetch', workerFetch);
  const deferred = vi.mocked(after);
  deferred.mockClear();
  try {
    const response = await handlePortOneHostedWebhook(body('Transaction.Paid'), headers, options(environment));
    expect(response?.status).toBe(200);
    expect(workerFetch).not.toHaveBeenCalled();
    expect(deferred).toHaveBeenCalledTimes(1);
    const callback = deferred.mock.calls[0]?.[0];
    if (typeof callback !== 'function') throw new Error('Expected a deferred callback');
    await callback();
    expect(workerFetch).toHaveBeenCalledExactlyOnceWith(
      new URL('https://isolated-project.supabase.co/functions/v1/portone-hosted-recovery'),
      expect.objectContaining({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-portone-wake-secret': 'synthetic-portone-wake' },
        body: JSON.stringify({ environment }), redirect: 'error', signal: expect.any(AbortSignal),
      }),
    );
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
