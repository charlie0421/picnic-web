// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closedPayPalCredentialResolver } from '@/lib/payment/paypal-charge/orchestrator';
import { paypalLiveBindingHash, stubPayPalLiveEnvironment } from '../../helpers/paypal-live-fixture';

// The internal reconciliation job uses the same fail-closed resolver as the browser routes, with the same Host rule
// and the same Git branch identity. Every value is a synthetic fixture; no network call is made.
const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HOST = 'paypal-sandbox.preview.example.invalid';
const HASH = 'b'.repeat(64);
const SECRET = 'Q7pPriv-synthetic-sandbox-secret';
const JOB_SECRET = 'Q7pPriv-synthetic-job-secret';
// The isolated project URL. Global fetch throws, so no request reaches it.
const DB = 'https://xbnqqoqgewyiyowfkiwd.supabase.co';
const credential = { provider: 'PAYPAL', environment: 'SANDBOX', credentialRef: 'paypal.sandbox', bindingVersion: '1',
  bindingHash: HASH } as const;

function stubScope(patch: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = {
    NEXT_PUBLIC_SUPABASE_URL: DB, SUPABASE_URL: DB, SUPABASE_SERVICE_ROLE_KEY: 'Q7pPriv-synthetic-service-key',
    PAYPAL_OVERSEAS_SANDBOX_ENABLED: 'true', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'fix/web-payment-h1-pg15',
    VERCEL_PROJECT_ID: 'prj_SyntheticProject01', PAYPAL_OVERSEAS_SANDBOX_VERCEL_PROJECT_ID: 'prj_SyntheticProject01',
    PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: DB, PAYPAL_OVERSEAS_SANDBOX_HOST: HOST, PAYPAL_OVERSEAS_SANDBOX_USER_ID: ACCOUNT,
    PAYPAL_SANDBOX_CREDENTIAL_BINDING: JSON.stringify({ provider: 'PAYPAL', environment: 'SANDBOX', credentialRef: 'paypal.sandbox',
      bindingVersion: '1', bindingHash: HASH, clientId: 'synthetic-sandbox-client' }),
    PAYPAL_CHARGE_SECRET__PAYPAL_SANDBOX__SANDBOX: SECRET, INTERNAL_PAYMENT_RECONCILIATION_SECRET: JOB_SECRET, ...patch,
  };
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
}

async function chargeDeps(host: string | null) {
  const { createClosedReconciliationDeps } = await import('@/lib/payment/paypal-charge/reconciliation-entry');
  return createClosedReconciliationDeps().executorDeps({ host }).chargeDeps({ window: null } as never);
}

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(() => { throw new Error('UNEXPECTED_NETWORK'); })); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('reconciliation credential wiring', () => {
  it('resolves the pinned LIVE credential for operator recovery with new purchases closed', async () => {
    stubPayPalLiveEnvironment(ACCOUNT, { PAYPAL_OVERSEAS_LIVE_ENABLED: undefined });
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'synthetic-service-key');
    const { createClosedReconciliationDeps } = await import('@/lib/payment/paypal-charge/reconciliation-entry');
    const factory = createClosedReconciliationDeps().executorDeps;
    const scoped = factory({ host: 'www.picnic.fan', liveHost: 'www.picnic.fan' }).chargeDeps({ window: null } as never);
    const closed = factory({ host: 'www.picnic.fan', liveHost: null }).chargeDeps({ window: null } as never);
    const live = { provider: 'PAYPAL', environment: 'LIVE', credentialRef: 'paypal.live', bindingVersion: '4',
      bindingHash: paypalLiveBindingHash } as const;
    await expect(scoped.credentials.resolve(live)).resolves.toEqual({ clientId: 'synthetic-live-client', clientSecret: 'fixture-live-secret' });
    await expect(closed.credentials.resolve(live)).resolves.toBeNull();
  });

  it('resolves only the pinned SANDBOX binding for the exact incoming Host inside the scope', async () => {
    stubScope();
    const deps = await chargeDeps(HOST);
    await expect(deps.credentials.resolve(credential)).resolves.toEqual({ clientId: 'synthetic-sandbox-client', clientSecret: SECRET });
    await expect(deps.credentials.resolve({ ...credential, environment: 'LIVE' })).resolves.toBeNull();
  });

  it.each([
    ['no Host', null, {}],
    ['another Host', 'www.picnic.fan', {}],
    ['a Host with a port', HOST + ':443', {}],
    ['a production deployment', HOST, { VERCEL_ENV: 'production' }],
    ['another Git branch', HOST, { VERCEL_GIT_COMMIT_REF: 'fix/paypal-overseas-preview' }],
    ['no Git branch', HOST, { VERCEL_GIT_COMMIT_REF: '' }],
    ['the flag off', HOST, { PAYPAL_OVERSEAS_SANDBOX_ENABLED: '' }],
    ['the production database', HOST, { NEXT_PUBLIC_SUPABASE_URL: 'https://xtijtefcycoeqludlngc.supabase.co',
      PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: 'https://xtijtefcycoeqludlngc.supabase.co' }],
    ['the production custom domain', HOST, { NEXT_PUBLIC_SUPABASE_URL: 'https://api.picnic.fan',
      PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: 'https://api.picnic.fan' }],
    ['a server catalog on the production custom domain', HOST, { SUPABASE_URL: 'https://api.picnic.fan' }],
    ['an empty server catalog URL', HOST, { SUPABASE_URL: '' }],
    ['an unset server catalog URL', HOST, { SUPABASE_URL: undefined }],
  ] as const)('keeps the resolver closed with %s', async (_label, host, patch) => {
    stubScope(patch);
    expect((await chargeDeps(host)).credentials).toBe(closedPayPalCredentialResolver);
  });
});

describe('reconciliation job Host', () => {
  async function observedHost(url: string, headers: Record<string, string>, key: 'host' | 'liveHost' = 'host') {
    stubScope();
    const { createReconciliationHandler } = await import('@/lib/payment/paypal-charge/reconciliation-entry');
    const seen: Array<string | null> = [];
    // The executor dependencies stop the run right after the scope decision. The job secret check runs first, as before.
    const handler = createReconciliationHandler({ secret: () => JOB_SECRET, newId: () => '00000000-0000-4000-8000-000000000001',
      instanceId: 'fixture', maxItems: 1, log: () => undefined,
      executorDeps: scope => { seen.push(scope[key] ?? null); throw new Error('FIXTURE_STOP'); } });
    const response = await handler(new Request(url, { method: 'POST',
      headers: { 'x-payment-reconciliation-secret': JOB_SECRET, ...headers } }));
    expect(response.status).toBe(503);
    return seen;
  }

  it('passes the exact incoming Host of a job request', async () => {
    expect(await observedHost('https://' + HOST + '/api/internal/payment/paypal-reconciliation', { host: HOST })).toEqual([HOST]);
  });

  it.each([
    ['no Host header', 'https://' + HOST + '/x', {}],
    ['a Host header that differs from the URL', 'https://' + HOST + '/x', { host: 'www.picnic.fan' }],
    ['a forwarded host that differs', 'https://' + HOST + '/x', { host: HOST, 'x-forwarded-host': 'www.picnic.fan' }],
    ['a URL on another host', 'https://www.picnic.fan/x', { host: HOST }],
  ] as const)('passes no Host with %s', async (_label, url, headers) => {
    expect(await observedHost(url, headers)).toEqual([null]);
  });

  it('passes the production LIVE host with the proxy HTTPS header', async () => {
    const url = 'https://www.picnic.fan/api/internal/payment/paypal-reconciliation';
    expect(await observedHost(url, { host: 'www.picnic.fan', 'x-forwarded-proto': 'https' }, 'liveHost')).toEqual(['www.picnic.fan']);
    expect(await observedHost(url, { host: 'www.picnic.fan', 'x-forwarded-proto': 'http' }, 'liveHost')).toEqual([null]);
  });

  it('starts no run without the job secret', async () => {
    stubScope();
    const { createReconciliationHandler } = await import('@/lib/payment/paypal-charge/reconciliation-entry');
    const executorDeps = vi.fn();
    const handler = createReconciliationHandler({ secret: () => JOB_SECRET, newId: () => 'x', instanceId: 'fixture', maxItems: 1,
      log: () => undefined, executorDeps });
    const response = await handler(new Request('https://' + HOST + '/x', { method: 'POST', headers: { host: HOST } }));
    expect(response.status).toBe(401);
    expect(executorDeps).not.toHaveBeenCalled();
  });
});
