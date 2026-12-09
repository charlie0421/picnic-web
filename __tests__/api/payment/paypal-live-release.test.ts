// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as createQuote } from '@/app/api/payment/paypal/live/orders/route';
import { POST as createProviderOrder } from '@/app/api/payment/orders/[orderId]/paypal/provider-order/route';
import { POST as capture } from '@/app/api/payment/orders/[orderId]/paypal/capture/route';
import { POST as reconcile } from '@/app/api/payment/orders/[orderId]/paypal/reconcile/route';
import { GET as readStatus } from '@/app/api/payment/orders/[orderId]/paypal/status/route';
import { createReconciliationHandler } from '@/lib/payment/paypal-charge/reconciliation-entry';
import type { ReconciliationRepository } from '@/lib/payment/paypal-charge/reconciliation-repository';
import { paypalLiveBindingHash, stubPayPalLiveEnvironment } from '../../helpers/paypal-live-fixture';

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), profile: vi.fn(), context: vi.fn(), fetch: vi.fn() }));

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    auth: { getUser: mocks.getUser },
    from: () => ({ select: () => ({ eq: () => ({ is: () => ({ maybeSingle: mocks.profile }) }) }) }),
  }),
}));
vi.mock('@/lib/payment/paypal-charge/repository', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/payment/paypal-charge/repository')>(),
  createWebPaymentChargeRepository: () => ({ getChargeContext: mocks.context }),
}));
vi.mock('@/utils/log-safe-error', () => ({ logSafeError: vi.fn(), logSafeWarn: vi.fn() }));

const origin = 'https://www.picnic.fan';
const actor = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const orderId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const quoteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const quotePath = '/api/payment/paypal/live/orders';
const childPath = '/api/payment/orders/' + orderId + '/paypal/';
const params = { params: Promise.resolve({ orderId }) };
const input = { productId: 'STAR100', provider: 'paypal', billingCountry: 'US',
  requestId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', acceptedPolicyVersion: 'policy-v1' };

function session(id: string, is_anonymous = false) {
  mocks.getUser.mockResolvedValue({ data: { user: { id, is_anonymous } }, error: null });
}

function request(path: string, body?: object, headers: Record<string, string> = {}) {
  return new NextRequest(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: { host: 'www.picnic.fan', origin, 'content-type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  stubPayPalLiveEnvironment(actor, { PORTONE_REVIEWER_USER_ID: undefined });
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture-service-key');
  session(actor);
  mocks.profile.mockResolvedValue({ data: { is_admin: false, is_super_admin: false }, error: null });
  mocks.context.mockResolvedValue({ kind: 'NOT_FOUND' });
  mocks.fetch.mockImplementation(async () => Response.json({
    order_id: orderId, quote_id: quoteId, replayed: false,
    quote: { contract_version: 'web-payment-quote.v1', product_id: 'STAR100', product_name: 'Star 100',
      provider: 'PAYPAL', environment: 'LIVE', billing_country: 'US', currency: 'USD', amount_minor: '100',
      base_star: '100', product_bonus: '0', quantity: '1', issued_at: '2026-11-13T00:00:00Z', expires_at: '2026-11-13T00:15:00Z',
      accepted_policy_version: 'policy-v1', product_policy_version: 'product-v1', bonus_policy_version: 'bonus-v1',
      bonus_expiry_policy_version: 'expiry-v1', refund_policy_version: 'refund-v1', terms_policy_version: 'terms-v1',
      promotion_policy: { contract_version: 'web-payment-promotion.v1', campaign_code: 'CANDY_BOOST_DAY',
        state: 'CONDITIONAL', evaluation_time_basis: 'VERIFIED_PROVIDER_COMPLETED_AT' } },
  }));
  vi.stubGlobal('fetch', mocks.fetch);
});

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('PayPal LIVE release routes', () => {
  it('creates a LIVE quote with only the authenticated actor, approved inputs and server pin', async () => {
    const response = await createQuote(request(quotePath, input));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const body = await response.json();
    expect(body).toMatchObject({ orderId, quote: { provider: 'paypal', environment: 'LIVE', currency: 'USD' } });
    expect(JSON.stringify(body)).not.toMatch(/fixture-live-secret|live-merchant|bindingHash/);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    const [target, options] = mocks.fetch.mock.calls[0];
    expect(new URL(String(target)).pathname).toBe('/rest/v1/rpc/create_web_paypal_live_order');
    expect(JSON.parse(options.body)).toEqual({
      p_actor_user_id: actor, p_product_id: input.productId, p_billing_country: 'US',
      p_request_id: input.requestId, p_accepted_policy_version: 'policy-v1', p_binding_hash: paypalLiveBindingHash,
    });
  });

  it.each([
    ['a nonactor', other, false, 'US', {}],
    ['an anonymous actor', actor, true, 'US', {}],
    ['a Korean billing country', actor, false, 'kr', {}],
    ['the designated reviewer', actor, false, 'US', { PORTONE_REVIEWER_USER_ID: actor }],
    ['the disabled checkout', actor, false, 'US', { PAYPAL_OVERSEAS_LIVE_ENABLED: 'false' }],
  ] as const)('refuses %s before the service RPC', async (_label, id, anonymous, country, overrides) => {
    stubPayPalLiveEnvironment(actor, overrides);
    session(id, anonymous);
    const response = await createQuote(request(quotePath, { ...input, billingCountry: country }));
    expect(response.status).toBe(403);
    expect(mocks.profile).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('keeps a configured administrator on the existing payment paths', async () => {
    mocks.profile.mockResolvedValue({ data: { is_admin: false, is_super_admin: true }, error: null });
    expect((await createQuote(request(quotePath, input))).status).toBe(403);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('authenticates status before reading and scopes the read to the actual owner', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    expect((await readStatus(request(childPath + 'status'), params)).status).toBe(401);
    expect(mocks.context).not.toHaveBeenCalled();
    session(other);
    const result = await readStatus(request(childPath + 'status'), params);
    expect(result.status).toBe(404);
    expect(mocks.context).toHaveBeenCalledExactlyOnceWith(other, orderId);
  });

  it.each([
    ['provider-order', createProviderOrder, {}],
    ['capture', capture, { approvedProviderOrderId: 'FIXTUREORDER1' }],
    ['reconcile', reconcile, {}],
  ] as const)('refuses reviewer %s before any owner or provider reads', async (action, handler, body) => {
    vi.stubEnv('PORTONE_REVIEWER_USER_ID', other);
    session(other);
    expect((await handler(request(childPath + action, body), params)).status).toBe(403);
    expect(mocks.context).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('keeps status and submission recovery reachable after closing new checkout', async () => {
    vi.stubEnv('PAYPAL_OVERSEAS_LIVE_ENABLED', 'false');
    const context = { orderId, chargeAuthority: false, provider: 'PAYPAL', environment: 'LIVE', currency: 'USD', quantity: '1',
      amountMinor: '100', quoteHash: 'a'.repeat(64), rowVersion: '1', providerOrderId: 'FIXTUREORDER1',
      submissionIntentRecorded: false, paymentState: 'NOT_SUBMITTED', providerCaptureId: null, settlementState: 'NOT_INTAKE',
      contextId: null, reviewRequired: false };
    mocks.context.mockResolvedValue({ kind: 'FOUND', context });
    expect((await createProviderOrder(request(childPath + 'provider-order', {}), params)).status).toBe(403);
    expect(mocks.context).not.toHaveBeenCalled();
    expect(await (await readStatus(request(childPath + 'status'), params)).json()).toMatchObject({ state: 'STATUS' });
    expect(await (await reconcile(request(childPath + 'reconcile', {}), params)).json()).toMatchObject({ state: 'BLOCKED' });
    mocks.context.mockResolvedValue({ kind: 'FOUND', context: { ...context, submissionIntentRecorded: true } });
    const result = await reconcile(request(childPath + 'reconcile', {}), params);
    // The durable marker admits recovery. Missing binding data still prevents any provider call.
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ state: 'UNAVAILABLE' });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('checks the internal secret and exact LIVE deployment before starting or claiming a run', async () => {
    const queue = {
      recordRun: vi.fn(async () => ({ replayed: false })),
      claim: vi.fn<ReconciliationRepository['claim']>().mockResolvedValue({
        kind: 'CLAIMED', orderId, userId: other, leaseToken: quoteId, attempt: '1', dueReason: 'NEW',
      }),
      finish: vi.fn<ReconciliationRepository['finish']>().mockResolvedValue({ kind: 'FINISHED', queueState: 'ACTIVE',
        nextDueAt: '2026-11-13T00:01:00Z' }),
    };
    const chargeDeps = vi.fn();
    const executorDeps = vi.fn(() => ({ queue, recoveryActorId: actor, chargeDeps, nowMs: () => 0, log: vi.fn() }));
    const handler = createReconciliationHandler({ secret: () => 'fixture-operator-secret', executorDeps,
      newId: () => crypto.randomUUID(), instanceId: 'fixture-instance', maxItems: 1, log: vi.fn() });
    const path = '/api/internal/payment/paypal-reconciliation';
    const operator = { 'x-payment-reconciliation-secret': 'fixture-operator-secret' };
    expect((await handler(request(path, {}))).status).toBe(401);
    expect((await handler(request(path, {}, { ...operator, host: 'picnic.fan' }))).status).toBe(503);
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect((await handler(request(path, {}, operator))).status).toBe(503);
    expect(executorDeps).not.toHaveBeenCalled();
    expect(queue.claim).not.toHaveBeenCalled();
    stubPayPalLiveEnvironment(actor, { PAYPAL_OVERSEAS_LIVE_ENABLED: 'false' });
    expect((await handler(request(path, {}, operator))).status).toBe(200);
    expect(queue.claim).toHaveBeenCalledTimes(1);
    expect(queue.finish).toHaveBeenCalledExactlyOnceWith(orderId, quoteId, 'DEFERRED');
    expect(chargeDeps).not.toHaveBeenCalled();
  });
});
