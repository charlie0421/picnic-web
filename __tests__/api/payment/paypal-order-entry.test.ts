import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { stubPayPalLiveEnvironment } from '../../helpers/paypal-live-fixture';

const auth = vi.hoisted(() => ({ getUser: vi.fn(), create: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), profile: vi.fn() }));
const getChargeContext = vi.hoisted(() => vi.fn());
const getProviderBinding = vi.hoisted(() => vi.fn());
vi.mock('@/lib/payment/paypal-charge/repository', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/payment/paypal-charge/repository')>()),
  createWebPaymentChargeRepository: () => ({ getChargeContext }),
}));
vi.mock('@/lib/payment/paypal-charge/binding-source', () => ({
  createRpcChargeBindingSource: () => ({ getProviderBinding }),
}));
const checkout = vi.hoisted(() => ({
  createClient: vi.fn(), ensure: vi.fn(), capture: vi.fn(), reconcile: vi.fn(), status: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createSupabaseServerClient: auth.create }));
vi.mock('@supabase/supabase-js', async importOriginal => ({
  ...(await importOriginal<typeof import('@supabase/supabase-js')>()),
  createClient: checkout.createClient,
}));
vi.mock('@/lib/payment/paypal-charge/orchestrator', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/payment/paypal-charge/orchestrator')>()),
  ensurePayPalProviderOrder: checkout.ensure,
  capturePayPalOrder: checkout.capture,
  reconcilePayPalOrder: checkout.reconcile,
  getPayPalChargeStatus: checkout.status,
}));

const ORIGIN = 'https://www.picnic.fan';
const ORDER = 'decc5ea0-6c2b-4b08-8cd9-a6709a5e217f';
const USER = 'd7267ab1-ebf3-4a90-8abc-52fc608f78ea';
const PROVIDER_ORDER = '1P746844G7552750R';
const param = (orderId = ORDER) => ({ params: Promise.resolve({ orderId }) });

function request(path: string, input?: unknown, origin = ORIGIN) {
  const url = ORIGIN + '/api/payment/orders/' + ORDER + '/paypal/' + path;
  if (input === undefined) return new NextRequest(url);
  return new NextRequest(url, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(input) });
}

const load = {
  'provider-order': async () => (await import('@/app/api/payment/orders/[orderId]/paypal/provider-order/route')).POST,
  capture: async () => (await import('@/app/api/payment/orders/[orderId]/paypal/capture/route')).POST,
  reconcile: async () => (await import('@/app/api/payment/orders/[orderId]/paypal/reconcile/route')).POST,
  status: async () => (await import('@/app/api/payment/orders/[orderId]/paypal/status/route')).GET,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture-service-key');
  auth.create.mockResolvedValue({ auth: { getUser: auth.getUser }, from: auth.from });
  auth.from.mockReturnValue({ select: auth.select });
  auth.select.mockReturnValue({ eq: auth.eq });
  auth.eq.mockReturnValue({ maybeSingle: auth.profile });
  auth.profile.mockResolvedValue({ data: { is_super_admin: true }, error: null });
  getChargeContext.mockResolvedValue({ kind: 'FOUND', context: { provider: 'PAYPAL', environment: 'SANDBOX' } });
  auth.getUser.mockResolvedValue({ data: { user: { id: USER } }, error: null });
  checkout.createClient.mockReturnValue({});
  checkout.ensure.mockResolvedValue({ kind: 'PROVIDER_ORDER_READY', providerOrderId: PROVIDER_ORDER, replayed: true });
  checkout.capture.mockResolvedValue({ kind: 'INTAKE_PENDING', replayed: false });
  checkout.reconcile.mockResolvedValue({ kind: 'SUBMISSION_UNKNOWN' });
  checkout.status.mockResolvedValue({ kind: 'STATUS', paymentState: 'NOT_SUBMITTED', settlementState: 'NOT_INTAKE',
    reviewRequired: false });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('server-order PayPal routes', () => {
  it.each(['capture', 'provider-order'] as const)('refuses non-admin sandbox %s before checkout', async path => {
    auth.profile.mockResolvedValue({ data: { is_admin: false, is_super_admin: false }, error: null });
    const response = await (await load[path]())(request(path, path === 'capture' ? { approvedProviderOrderId: PROVIDER_ORDER } : {}), param());
    expect(response.status).toBe(403);
    expect(getChargeContext).toHaveBeenCalledWith(USER, ORDER);
    expect(auth.from).toHaveBeenCalledWith('user_profiles');
    expect(auth.eq).toHaveBeenCalledWith('id', USER);
    expect(checkout.capture).not.toHaveBeenCalled();
    expect(checkout.ensure).not.toHaveBeenCalled();
  });

  it('refuses to disclose a LIVE link outside the production scope', async () => {
    getChargeContext.mockResolvedValue({ kind: 'FOUND', context: { provider: 'PAYPAL', environment: 'LIVE' } });
    const response = await (await load['provider-order']())(request('provider-order', {}), param());
    expect(response.status).toBe(403);
    expect(checkout.ensure).not.toHaveBeenCalled();
    expect(auth.from).not.toHaveBeenCalled();
  });

  describe('overseas PayPal LIVE routes on the canonical host', () => {
    function liveRequest(action: 'provider-order' | 'capture' | 'reconcile' | 'status') {
      const url = `${ORIGIN}/api/payment/orders/${ORDER}/paypal/${action}`;
      const headers = { host: 'www.picnic.fan', origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-proto': 'https' };
      return new NextRequest(url, action === 'status' ? { headers } : { method: 'POST', headers,
        body: JSON.stringify(action === 'capture' ? { approvedProviderOrderId: PROVIDER_ORDER } : {}) });
    }

    beforeEach(() => {
      getChargeContext.mockResolvedValue({ kind: 'FOUND', context: { provider: 'PAYPAL', environment: 'LIVE',
        providerOrderId: PROVIDER_ORDER, providerCaptureId: null, paymentState: 'NOT_SUBMITTED',
        settlementState: 'NOT_INTAKE', submissionIntentRecorded: false } });
    });

    it('admits the scoped owner without the SANDBOX administrator role', async () => {
      stubPayPalLiveEnvironment(USER);
      const response = await (await load['provider-order']())(liveRequest('provider-order'), param());
      expect(response.status).toBe(200);
      expect(auth.from).not.toHaveBeenCalled();
      expect(checkout.ensure).toHaveBeenCalledOnce();
    });

    it.each(['provider-order', 'capture', 'reconcile'] as const)('refuses %s for a different authenticated owner', async action => {
      stubPayPalLiveEnvironment(ORDER);
      expect((await (await load[action]())(liveRequest(action), param())).status).toBe(403);
      expect(checkout.ensure).not.toHaveBeenCalled();
      expect(checkout.capture).not.toHaveBeenCalled();
      expect(checkout.reconcile).not.toHaveBeenCalled();
    });

    it('keeps status and eligible recovery available after the Web kill switch closes new charges', async () => {
      stubPayPalLiveEnvironment(USER, { PAYPAL_OVERSEAS_LIVE_ENABLED: undefined });
      const invoke = async (action: 'provider-order' | 'capture' | 'reconcile' | 'status') =>
        (await load[action]())(liveRequest(action), param());
      expect((await invoke('status')).status).toBe(200);
      expect((await invoke('provider-order')).status).toBe(403);
      expect((await invoke('capture')).status).toBe(403);
      expect((await invoke('reconcile')).status).toBe(403);
      expect(checkout.reconcile).not.toHaveBeenCalled();
      getChargeContext.mockResolvedValue({ kind: 'FOUND', context: { provider: 'PAYPAL', environment: 'LIVE',
        providerOrderId: PROVIDER_ORDER, providerCaptureId: null, paymentState: 'SUBMISSION_UNKNOWN',
        settlementState: 'NOT_INTAKE', submissionIntentRecorded: true } });
      expect((await invoke('reconcile')).status).toBe(200);
      expect(checkout.ensure).not.toHaveBeenCalled();
      expect(checkout.capture).not.toHaveBeenCalled();
      expect(checkout.reconcile).toHaveBeenCalledExactlyOnceWith(expect.any(Object),
        { actorUserId: USER, orderId: ORDER, recoveryOnly: true });
    });
  });

  it('fails closed on a sandbox profile lookup error', async () => {
    auth.profile.mockResolvedValue({ data: null, error: { code: 'timeout' } });
    const response = await (await load.capture())(request('capture', { approvedProviderOrderId: PROVIDER_ORDER }), param());
    expect(response.status).toBe(503);
    expect(checkout.capture).not.toHaveBeenCalled();
  });
  it.each([
    ['provider-order', {}, 'ensure', 'PROVIDER_ORDER_READY'],
    ['capture', { approvedProviderOrderId: PROVIDER_ORDER }, 'capture', 'INTAKE_PENDING'],
    ['reconcile', {}, 'reconcile', 'SUBMISSION_UNKNOWN'],
    ['status', undefined, 'status', 'STATUS'],
  ] as const)('passes only session actor and order input to %s', async (path, input, called, state) => {
    const handler = await load[path]();
    const result = await handler(request(path, input), param());
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toContain('no-store');
    expect(result.headers.get('vary')).toContain('Authorization');
    const args = path === 'capture' ? { actorUserId: USER, orderId: ORDER, ...input } : { actorUserId: USER, orderId: ORDER };
    expect(checkout[called]).toHaveBeenCalledExactlyOnceWith(expect.any(Object), args);
    const expected = { contractVersion: 'web-payment-charge.v1', orderId: ORDER, state, newOrderAllowed: false };
    if (path === 'provider-order') {
      expect(await result.json()).toEqual({ ...expected, providerOrderId: PROVIDER_ORDER });
    } else if (path === 'status') {
      expect(await result.json()).toEqual({ ...expected, paymentState: 'NOT_SUBMITTED', settlementState: 'NOT_INTAKE',
        reviewRequired: false });
    } else {
      expect(await result.json()).toEqual(expected);
    }
  });

  it.each([
    [{ approvedProviderOrderId: PROVIDER_ORDER, actorUserId: USER }],
    [{ approvedProviderOrderId: PROVIDER_ORDER, amountMinor: '1' }],
    [{ approvedProviderOrderId: '../bad' }],
    [{ approvedProviderOrderId: PROVIDER_ORDER + '\n' }],
    [[]],
  ])('rejects malformed capture input before authentication or service client', async (body) => {
    const handler = await load.capture();
    const result = await handler(request('capture', body), param());
    expect(result.status).toBe(400);
    expect(auth.create).not.toHaveBeenCalled();
    expect(checkout.createClient).not.toHaveBeenCalled();
    expect(checkout.capture).not.toHaveBeenCalled();
  });

  it('rejects a cross-origin POST before authentication', async () => {
    const handler = await load.capture();
    expect((await handler(request('capture', { approvedProviderOrderId: PROVIDER_ORDER }, 'https://other.invalid'), param())).status).toBe(403);
    expect(auth.create).not.toHaveBeenCalled();
    expect(checkout.createClient).not.toHaveBeenCalled();
  });

  it('rejects missing authentication before creating the service client', async () => {
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const handler = await load.capture();
    expect((await handler(request('capture', { approvedProviderOrderId: PROVIDER_ORDER }), param())).status).toBe(401);
    expect(checkout.createClient).not.toHaveBeenCalled();
    expect(checkout.capture).not.toHaveBeenCalled();
  });

  it('rejects invalid path parameters before authentication', async () => {
    const handler = await load.status();
    expect((await handler(request('status'), param('not-an-order'))).status).toBe(400);
    expect(auth.create).not.toHaveBeenCalled();
    expect(checkout.createClient).not.toHaveBeenCalled();
  });

  it('keeps a non-owner response indistinguishable from a missing order', async () => {
    checkout.capture.mockResolvedValueOnce({ kind: 'NOT_FOUND' });
    const handler = await load.capture();
    const result = await handler(request('capture', { approvedProviderOrderId: PROVIDER_ORDER }), param());
    expect(result.status).toBe(404);
    expect(await result.json()).toEqual({ contractVersion: 'web-payment-charge.v1', orderId: ORDER,
      state: 'NOT_FOUND', newOrderAllowed: false });
  });

  it('does not expose the internal reason of an unavailable workflow', async () => {
    checkout.capture.mockResolvedValueOnce({ kind: 'UNAVAILABLE', stage: 'CREDENTIAL', secret: 'fixture-never-disclose' });
    const handler = await load.capture();
    const result = await handler(request('capture', { approvedProviderOrderId: PROVIDER_ORDER }), param());
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ contractVersion: 'web-payment-charge.v1', orderId: ORDER,
      state: 'UNAVAILABLE', newOrderAllowed: false });
  });

  it('keeps the credential resolver closed even when legacy env values are present', async () => {
    vi.stubEnv('PAYPAL_CLIENT_ID', 'legacy-fixture-id');
    vi.stubEnv('PAYPAL_CLIENT_SECRET', 'legacy-fixture-secret');
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const handler = await load.capture();
    await handler(request('capture', { approvedProviderOrderId: PROVIDER_ORDER }), param());
    const deps = checkout.capture.mock.calls[0][0];
    const { closedPayPalCredentialResolver } = await import('@/lib/payment/paypal-charge/orchestrator');
    expect(deps.credentials).toBe(closedPayPalCredentialResolver);
    await expect(deps.credentials.resolve({ provider: 'PAYPAL', environment: 'LIVE',
      credentialRef: 'fixture', bindingVersion: '1', bindingHash: 'a'.repeat(64) })).resolves.toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps unexpected errors after route validation in the same safe 503 DTO', async () => {
    checkout.capture.mockRejectedValueOnce(new Error('fixture-never-disclose'));
    const handler = await load.capture();
    const result = await handler(request('capture', { approvedProviderOrderId: PROVIDER_ORDER }), param());
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ contractVersion: 'web-payment-charge.v1', orderId: ORDER,
      state: 'UNAVAILABLE', newOrderAllowed: false });
  });

  it('keeps the review account out of sandbox checkout even as an administrator', async () => {
    vi.stubEnv('PORTONE_REVIEWER_USER_ID', USER);
    const response = await (await load['provider-order']())(request('provider-order', {}), param());
    expect(response.status).toBe(403);
    expect(checkout.ensure).not.toHaveBeenCalled();
  });

  it.each([
    '{"approvedProviderOrderId":"X","approvedProviderOrderId":"1P746844G7552750R"}',
    '\uFEFF{"approvedProviderOrderId":"1P746844G7552750R"}',
  ])('refuses ambiguous JSON body %s', async body => {
    const handler = await load.capture();
    const result = await handler(new NextRequest(ORIGIN + '/capture', { method: 'POST', body,
      headers: { origin: ORIGIN, 'content-type': 'application/json' } }), param());
    expect(result.status).toBe(400);
    expect(auth.create).not.toHaveBeenCalled();
  });
});

// Synthetic overseas SANDBOX scope. Every value is a fixture; no real secret, project or database is read.
const SANDBOX_HOST = 'paypal-sandbox.preview.example.invalid';
const SANDBOX_ORIGIN = 'https://' + SANDBOX_HOST;
const SANDBOX_HASH = 'b'.repeat(64);
const SANDBOX_SECRET = 'Q7pPriv-synthetic-sandbox-secret';
function stubSandboxScope(patch: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = {
    PAYPAL_OVERSEAS_SANDBOX_ENABLED: 'true', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'fix/web-payment-h1-pg15',
    VERCEL_PROJECT_ID: 'prj_SyntheticProject01',
    // The isolated project URL. The service client is mocked, so no request reaches it.
    PAYPAL_OVERSEAS_SANDBOX_VERCEL_PROJECT_ID: 'prj_SyntheticProject01', NEXT_PUBLIC_SUPABASE_URL: 'https://xbnqqoqgewyiyowfkiwd.supabase.co',
    PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: 'https://xbnqqoqgewyiyowfkiwd.supabase.co', SUPABASE_URL: 'https://xbnqqoqgewyiyowfkiwd.supabase.co',
    PAYPAL_OVERSEAS_SANDBOX_HOST: SANDBOX_HOST, PAYPAL_OVERSEAS_SANDBOX_USER_ID: USER,
    PAYPAL_SANDBOX_CREDENTIAL_BINDING: JSON.stringify({ provider: 'PAYPAL', environment: 'SANDBOX', credentialRef: 'paypal.sandbox',
      bindingVersion: '1', bindingHash: SANDBOX_HASH, clientId: 'synthetic-sandbox-client' }),
    PAYPAL_CHARGE_SECRET__PAYPAL_SANDBOX__SANDBOX: SANDBOX_SECRET, ...patch,
  };
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
}
// The Host header follows the URL unless a case overrides it.
function sandboxRequest(path: string, input: unknown, origin = SANDBOX_ORIGIN, extra: Record<string, string> = {}) {
  return new NextRequest(origin + '/api/payment/orders/' + ORDER + '/paypal/' + path, { method: 'POST',
    headers: { origin, host: new URL(origin).host, 'content-type': 'application/json', ...extra }, body: JSON.stringify(input) });
}
const sandboxCredential = { provider: 'PAYPAL', environment: 'SANDBOX', credentialRef: 'paypal.sandbox', bindingVersion: '1',
  bindingHash: SANDBOX_HASH } as const;
const CONTEXT = '5b1c0a3e-9f61-4d2a-8f0e-0c7e2d4b6a11';
const pinnedBinding = (patch: Record<string, unknown> = {}) => ({ orderId: ORDER, contextId: CONTEXT, provider: 'PAYPAL',
  environment: 'SANDBOX', billingCountry: 'US', scope: { account_id: 'a', merchant_id: 'm' }, bindingId: CONTEXT,
  bindingVersion: '1', bindingHash: SANDBOX_HASH, credentialRef: 'paypal.sandbox', expectedPayPalClientId: 'synthetic-sandbox-client',
  ...patch });

describe('overseas PayPal SANDBOX scope on the charge routes', () => {
  beforeEach(() => {
    auth.profile.mockResolvedValue({ data: { is_admin: false, is_super_admin: false }, error: null });
    // A new order: no provider context yet, so the orchestrator checks the binding after prepare.
    getChargeContext.mockResolvedValue({ kind: 'FOUND', context: { provider: 'PAYPAL', environment: 'SANDBOX', contextId: null } });
    getProviderBinding.mockResolvedValue(pinnedBinding());
  });

  it.each(['capture', 'provider-order', 'reconcile'] as const)('blocks %s for a different signed-in user', async path => {
    stubSandboxScope({ PAYPAL_OVERSEAS_SANDBOX_USER_ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
    const response = await (await load[path]())(sandboxRequest(path, path === 'capture' ? { approvedProviderOrderId: PROVIDER_ORDER } : {}),
      param());
    expect(response.status).toBe(403);
    expect(getChargeContext).not.toHaveBeenCalled();
  });

  it.each(['capture', 'provider-order'] as const)('lets an ordinary owner continue %s inside the scope with the pinned resolver', async path => {
    stubSandboxScope();
    const response = await (await load[path]())(sandboxRequest(path, path === 'capture' ? { approvedProviderOrderId: PROVIDER_ORDER } : {}),
      param());
    expect(response.status).toBe(200);
    expect(getChargeContext).toHaveBeenCalledWith(USER, ORDER);
    // The scope replaces the administrator check. Ownership, entry, claim and allowlist stay with the DB gates.
    expect(auth.from).not.toHaveBeenCalled();
    const deps = checkout[path === 'capture' ? 'capture' : 'ensure'].mock.calls[0][0];
    await expect(deps.credentials.resolve(sandboxCredential)).resolves.toEqual({ clientId: 'synthetic-sandbox-client',
      clientSecret: SANDBOX_SECRET });
    await expect(deps.credentials.resolve({ ...sandboxCredential, environment: 'LIVE' })).resolves.toBeNull();
  });

  it.each([
    ['another host', {}, 'https://www.picnic.fan', {}],
    ['a Host header that differs from the URL', {}, SANDBOX_ORIGIN, { host: 'www.picnic.fan' }],
    ['a forwarded host that differs', {}, SANDBOX_ORIGIN, { 'x-forwarded-host': 'www.picnic.fan' }],
    ['a production deployment', { VERCEL_ENV: 'production' }, SANDBOX_ORIGIN, {}],
    ['another Git branch', { VERCEL_GIT_COMMIT_REF: 'fix/paypal-overseas-preview' }, SANDBOX_ORIGIN, {}],
    ['the flag off', { PAYPAL_OVERSEAS_SANDBOX_ENABLED: 'false' }, SANDBOX_ORIGIN, {}],
    ['another project', { VERCEL_PROJECT_ID: 'prj_OtherProject0001' }, SANDBOX_ORIGIN, {}],
    ['another database', { PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: 'https://other.invalid' }, SANDBOX_ORIGIN, {}],
    ['the production custom domain', { NEXT_PUBLIC_SUPABASE_URL: 'https://api.picnic.fan',
      PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: 'https://api.picnic.fan' }, SANDBOX_ORIGIN, {}],
    ['a server catalog on the production custom domain', { SUPABASE_URL: 'https://api.picnic.fan' }, SANDBOX_ORIGIN, {}],
    // The catalog client reads SUPABASE_URL directly. A missing value is not replaced by the public URL.
    ['an empty server catalog URL', { SUPABASE_URL: '' }, SANDBOX_ORIGIN, {}],
    ['an unset server catalog URL', { SUPABASE_URL: undefined }, SANDBOX_ORIGIN, {}],
  ] as const)('keeps sandbox checkout administrator-only and the resolver closed with %s', async (_label, patch, origin, extra) => {
    stubSandboxScope(patch);
    const response = await (await load.capture())(sandboxRequest('capture', { approvedProviderOrderId: PROVIDER_ORDER }, origin, extra),
      param());
    expect(response.status).toBe(403);
    expect(checkout.capture).not.toHaveBeenCalled();
    auth.profile.mockResolvedValue({ data: { is_admin: true, is_super_admin: false }, error: null });
    expect((await (await load.capture())(sandboxRequest('capture', { approvedProviderOrderId: PROVIDER_ORDER }, origin, extra), param()))
      .status).toBe(200);
    const { closedPayPalCredentialResolver } = await import('@/lib/payment/paypal-charge/orchestrator');
    expect(checkout.capture.mock.calls[0][0].credentials).toBe(closedPayPalCredentialResolver);
    expect(getProviderBinding).not.toHaveBeenCalled();
  });

  it.each(['provider-order', 'capture', 'reconcile'] as const)('keeps the review account out of %s inside the scope', async path => {
    stubSandboxScope({ PORTONE_REVIEWER_USER_ID: USER });
    const response = await (await load[path]())(sandboxRequest(path, path === 'capture' ? { approvedProviderOrderId: PROVIDER_ORDER } : {}),
      param());
    expect(response.status).toBe(403);
    expect(getChargeContext).not.toHaveBeenCalled();
    expect(checkout.ensure).not.toHaveBeenCalled(); expect(checkout.capture).not.toHaveBeenCalled();
    expect(checkout.reconcile).not.toHaveBeenCalled();
  });

  it('keeps the review account out of provider-facing reconcile outside the scope too', async () => {
    vi.stubEnv('PORTONE_REVIEWER_USER_ID', USER);
    const response = await (await load.reconcile())(request('reconcile', {}), param());
    expect(response.status).toBe(403);
    expect(checkout.reconcile).not.toHaveBeenCalled();
  });

  it('still gives the review account the status of its own order', async () => {
    stubSandboxScope({ PORTONE_REVIEWER_USER_ID: USER });
    const response = await (await load.status())(request('status'), param());
    expect(response.status).toBe(200);
    expect(checkout.status).toHaveBeenCalledExactlyOnceWith(expect.any(Object), { actorUserId: USER, orderId: ORDER });
  });

  it('wires the same pinned resolver into owner recovery after the pinned binding check', async () => {
    stubSandboxScope();
    getChargeContext.mockResolvedValue({ kind: 'FOUND', context: { provider: 'PAYPAL', environment: 'SANDBOX', contextId: CONTEXT } });
    const response = await (await load.reconcile())(sandboxRequest('reconcile', {}), param());
    expect(response.status).toBe(200);
    expect(getProviderBinding).toHaveBeenCalledWith(USER, ORDER);
    const deps = checkout.reconcile.mock.calls[0][0];
    await expect(deps.credentials.resolve(sandboxCredential)).resolves.toMatchObject({ clientId: 'synthetic-sandbox-client' });
  });

  it('replays a linked provider order to an ordinary owner only with the pinned non-KR binding', async () => {
    stubSandboxScope();
    getChargeContext.mockResolvedValue({ kind: 'FOUND', context: { provider: 'PAYPAL', environment: 'SANDBOX', contextId: CONTEXT,
      providerOrderId: PROVIDER_ORDER } });
    const response = await (await load['provider-order']())(sandboxRequest('provider-order', {}), param());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ providerOrderId: PROVIDER_ORDER });
  });

  const REFUSED_BINDINGS: Array<[string, () => void]> = [
    ['a KR binding', () => getProviderBinding.mockResolvedValue(pinnedBinding({ billingCountry: 'KR' }))],
    ['a LIVE binding', () => getProviderBinding.mockResolvedValue(pinnedBinding({ environment: 'LIVE' }))],
    ['another credential reference', () => getProviderBinding.mockResolvedValue(pinnedBinding({ credentialRef: 'paypal.other' }))],
    ['another binding hash', () => getProviderBinding.mockResolvedValue(pinnedBinding({ bindingHash: 'c'.repeat(64) }))],
    ['another binding version', () => getProviderBinding.mockResolvedValue(pinnedBinding({ bindingVersion: '2' }))],
    ['another expected app', () => getProviderBinding.mockResolvedValue(pinnedBinding({ expectedPayPalClientId: 'other-client' }))],
    ['a missing verification binding', () => getProviderBinding.mockResolvedValue({ kind: 'VERIFICATION_BINDING_REQUIRED' })],
  ];
  describe.each(['provider-order', 'capture', 'reconcile'] as const)('%s with an existing context', path => {
    it.each(REFUSED_BINDINGS)('refuses %s before disclosure or any provider access', async (_label, arrange) => {
      stubSandboxScope();
      arrange();
      getChargeContext.mockResolvedValue({ kind: 'FOUND', context: { provider: 'PAYPAL', environment: 'SANDBOX', contextId: CONTEXT,
        providerOrderId: PROVIDER_ORDER } });
      const response = await (await load[path]())(sandboxRequest(path, path === 'capture' ? { approvedProviderOrderId: PROVIDER_ORDER } : {}),
        param());
      expect(response.status).toBe(403);
      expect(JSON.stringify(await response.json())).not.toContain(PROVIDER_ORDER);
      expect(checkout.ensure).not.toHaveBeenCalled(); expect(checkout.capture).not.toHaveBeenCalled();
      expect(checkout.reconcile).not.toHaveBeenCalled();
    });

    it('fails closed when the binding read fails', async () => {
      stubSandboxScope();
      getProviderBinding.mockRejectedValue(new Error('fixture-rpc-failure'));
      getChargeContext.mockResolvedValue({ kind: 'FOUND', context: { provider: 'PAYPAL', environment: 'SANDBOX', contextId: CONTEXT,
        providerOrderId: PROVIDER_ORDER } });
      const response = await (await load[path]())(sandboxRequest(path, path === 'capture' ? { approvedProviderOrderId: PROVIDER_ORDER } : {}),
        param());
      expect(response.status).toBe(503);
      expect(JSON.stringify(await response.json())).not.toContain(PROVIDER_ORDER);
      expect(checkout.ensure).not.toHaveBeenCalled(); expect(checkout.capture).not.toHaveBeenCalled();
      expect(checkout.reconcile).not.toHaveBeenCalled();
    });
  });

  // A LIVE order is immutable: its environment never becomes SANDBOX. Inside the dedicated SANDBOX scope it is
  // refused before a linked provider order ID is released or any binding read or provider-facing step starts.
  const liveContext = (contextId: string | null, providerOrderId: string | null) => Object.freeze({ provider: 'PAYPAL',
    environment: 'LIVE', contextId, providerOrderId });
  describe.each(['provider-order', 'capture', 'reconcile'] as const)('%s with a LIVE owned context inside the scope', path => {
    it.each([
      ['a linked provider order', CONTEXT, PROVIDER_ORDER],
      ['no provider context yet', null, null],
    ] as const)('refuses %s before disclosure or any downstream call', async (_label, contextId, providerOrderId) => {
      stubSandboxScope();
      getChargeContext.mockResolvedValue({ kind: 'FOUND', context: liveContext(contextId, providerOrderId) });
      // The pinned binding would match. The LIVE context alone decides.
      const response = await (await load[path]())(sandboxRequest(path, path === 'capture' ? { approvedProviderOrderId: PROVIDER_ORDER } : {}),
        param());
      expect(response.status).toBe(403);
      const body = JSON.stringify(await response.json());
      expect(body).not.toContain(PROVIDER_ORDER);
      expect(body).not.toContain('providerOrderId');
      expect(getChargeContext).toHaveBeenCalledWith(USER, ORDER);
      expect(getProviderBinding).not.toHaveBeenCalled();
      expect(auth.from).not.toHaveBeenCalled();
      expect(checkout.ensure).not.toHaveBeenCalled(); expect(checkout.capture).not.toHaveBeenCalled();
      expect(checkout.reconcile).not.toHaveBeenCalled(); expect(checkout.status).not.toHaveBeenCalled();
    });

    it('refuses an administrator too', async () => {
      stubSandboxScope();
      auth.profile.mockResolvedValue({ data: { is_admin: true, is_super_admin: true }, error: null });
      getChargeContext.mockResolvedValue({ kind: 'FOUND', context: liveContext(CONTEXT, PROVIDER_ORDER) });
      const response = await (await load[path]())(sandboxRequest(path, path === 'capture' ? { approvedProviderOrderId: PROVIDER_ORDER } : {}),
        param());
      expect(response.status).toBe(403);
      expect(JSON.stringify(await response.json())).not.toContain(PROVIDER_ORDER);
      expect(checkout.ensure).not.toHaveBeenCalled(); expect(checkout.capture).not.toHaveBeenCalled();
      expect(checkout.reconcile).not.toHaveBeenCalled();
    });
  });

  it('keeps owner status available for a LIVE order inside the scope', async () => {
    stubSandboxScope();
    getChargeContext.mockResolvedValue({ kind: 'FOUND', context: liveContext(CONTEXT, PROVIDER_ORDER) });
    const response = await (await load.status())(new NextRequest(SANDBOX_ORIGIN + '/api/payment/orders/' + ORDER + '/paypal/status',
      { headers: { host: SANDBOX_HOST } }), param());
    expect(response.status).toBe(200);
    expect(checkout.status).toHaveBeenCalledExactlyOnceWith(expect.any(Object), { actorUserId: USER, orderId: ORDER });
  });

  it.each(['provider-order', 'capture', 'reconcile'] as const)('closes %s for a LIVE owned context outside the LIVE scope',
    async path => {
      vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://api.picnic.fan');
      getChargeContext.mockResolvedValue({ kind: 'FOUND', context: liveContext(CONTEXT, PROVIDER_ORDER) });
      const response = await (await load[path]())(request(path, path === 'capture' ? { approvedProviderOrderId: PROVIDER_ORDER } : {}),
        param());
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'WEB_PAYMENT_NOT_AVAILABLE' });
      expect(auth.from).not.toHaveBeenCalled();
      expect(getProviderBinding).not.toHaveBeenCalled();
      const called = path === 'provider-order' ? checkout.ensure : path === 'capture' ? checkout.capture : checkout.reconcile;
      expect(called).not.toHaveBeenCalled();
    });

  it('keeps owner reconcile outside the scope unchanged: no context read and the closed resolver', async () => {
    const response = await (await load.reconcile())(request('reconcile', {}), param());
    expect(response.status).toBe(200);
    expect(getChargeContext).not.toHaveBeenCalled();
    const { closedPayPalCredentialResolver } = await import('@/lib/payment/paypal-charge/orchestrator');
    expect(checkout.reconcile.mock.calls[0][0].credentials).toBe(closedPayPalCredentialResolver);
  });
});
