// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { payPalLiveChargeAuthority, payPalLiveRequestHost, readPayPalLiveScope } from '@/lib/payment/paypal-charge/live-scope';
import type { ProviderChargeBinding } from '@/lib/payment/paypal-charge/orchestrator';

const HOST = 'www.picnic.fan';
const ACTOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORDER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const hash = 'a'.repeat(64);
const pinned = { provider: 'PAYPAL', environment: 'LIVE', credentialRef: 'paypal.live.overseas', bindingVersion: '7',
  bindingHash: hash, accountId: 'account-a', merchantId: 'merchant-a', clientId: 'client-a' };
const env = {
  PAYPAL_OVERSEAS_LIVE_ENABLED: 'true', PAYPAL_OVERSEAS_LIVE_USER_ID: ACTOR,
  PAYPAL_OVERSEAS_LIVE_VERCEL_PROJECT_ID: 'prj_SyntheticProject01', VERCEL_PROJECT_ID: 'prj_SyntheticProject01',
  VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main', NEXT_PUBLIC_SUPABASE_URL: 'https://api.picnic.fan',
  SUPABASE_URL: 'https://xtijtefcycoeqludlngc.supabase.co', NEXT_PUBLIC_PAYPAL_ENV: 'sandbox',
  NEXT_PUBLIC_PAYPAL_CLIENT_ID: 'fixture-legacy-client', NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION: 'policy-1',
  PAYPAL_LIVE_CREDENTIAL_BINDING: JSON.stringify(pinned), PAYPAL_CHARGE_SECRET__PAYPAL_LIVE_OVERSEAS__LIVE: 'fixture-secret',
};
const binding: ProviderChargeBinding = {
  orderId: ORDER, contextId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', bindingId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  provider: 'PAYPAL', environment: 'LIVE', billingCountry: 'US', scope: { account_id: 'account-a', merchant_id: 'merchant-a' },
  credentialRef: 'paypal.live.overseas', bindingVersion: '7', bindingHash: hash, expectedPayPalClientId: 'client-a',
};

describe('overseas PayPal LIVE production scope', () => {
  it('selects the pinned public app only with the explicitly enabled production deployment', () => {
    const scope = readPayPalLiveScope(HOST, env);
    expect(scope?.actorUserId).toBe(ACTOR);
    expect(scope?.checkout).toEqual({ clientId: 'client-a', policyVersion: 'policy-1' });
  });

  it('derives the LIVE SDK client ID from the server pin independently of the legacy PayPal configuration', () => {
    for (const legacy of [{}, { NEXT_PUBLIC_PAYPAL_ENV: undefined, NEXT_PUBLIC_PAYPAL_CLIENT_ID: undefined }]) {
      expect(readPayPalLiveScope(HOST, { ...env, ...legacy })?.checkout)
        .toEqual({ clientId: pinned.clientId, policyVersion: 'policy-1' });
    }
  });

  it.each([
    ['another production alias', 'picnic.fan', {}],
    ['a preview deployment', HOST, { VERCEL_ENV: 'preview' }],
    ['a preview Git ref', HOST, { VERCEL_GIT_COMMIT_REF: 'feat/preview' }],
    ['another Vercel project', HOST, { VERCEL_PROJECT_ID: 'prj_OtherProject01' }],
    ['another Supabase project', HOST, { NEXT_PUBLIC_SUPABASE_URL: 'https://db.example.invalid' }],
    ['another catalog database', HOST, { SUPABASE_URL: 'https://db.example.invalid' }],
    ['no selected account', HOST, { PAYPAL_OVERSEAS_LIVE_USER_ID: undefined }],
    ['the designated reviewer', HOST, { PORTONE_REVIEWER_USER_ID: ACTOR }],
    ['a SANDBOX binding', HOST, { PAYPAL_LIVE_CREDENTIAL_BINDING: JSON.stringify({ ...pinned, environment: 'SANDBOX' }) }],
    ['no secret', HOST, { PAYPAL_CHARGE_SECRET__PAYPAL_LIVE_OVERSEAS__LIVE: undefined }],
  ] as const)('closes both purchase and provider recovery with %s', (_name, host, overrides) => {
    expect(readPayPalLiveScope(host, { ...env, ...overrides })).toBeNull();
  });

  it.each([
    { PAYPAL_OVERSEAS_LIVE_ENABLED: undefined },
    { PAYPAL_OVERSEAS_LIVE_ENABLED: 'false' },
    { NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION: undefined },
  ])('keeps resolution available for previously submitted eligible orders when checkout is closed (%j)', async overrides => {
    const scope = readPayPalLiveScope(HOST, { ...env, ...overrides });
    expect(scope?.checkout).toBeNull();
    const inner = { getProviderBinding: vi.fn(async () => binding) };
    const { bindings, credentials } = payPalLiveChargeAuthority(scope!, inner);
    await expect(bindings.getProviderBinding(ACTOR, ORDER)).resolves.toEqual(binding);
    await expect(credentials.resolve({ provider: 'PAYPAL', environment: 'LIVE', credentialRef: pinned.credentialRef,
      bindingVersion: '7', bindingHash: hash })).resolves.toEqual({ clientId: 'client-a', clientSecret: 'fixture-secret' });
  });

  it.each([
    { environment: 'SANDBOX' }, { billingCountry: 'KR' }, { expectedPayPalClientId: 'another-app' },
    { credentialRef: 'paypal.live.other' }, { bindingHash: 'b'.repeat(64) }, { bindingVersion: '8' },
    { scope: { account_id: 'another-account', merchant_id: 'merchant-a' } },
    { scope: { account_id: 'account-a', merchant_id: 'another-merchant' } },
  ] satisfies Partial<ProviderChargeBinding>[])('refuses an immutable binding mismatch (%j)', async overrides => {
    const { bindings } = payPalLiveChargeAuthority(readPayPalLiveScope(HOST, env)!,
      { getProviderBinding: async () => ({ ...binding, ...overrides }) });
    await expect(bindings.getProviderBinding(ACTOR, ORDER)).rejects.toThrow('PAYPAL_LIVE_BINDING_REFUSED');
  });

  it('refuses any other actor before reading the DB binding', async () => {
    const inner = { getProviderBinding: vi.fn(async () => binding) };
    const { bindings } = payPalLiveChargeAuthority(readPayPalLiveScope(HOST, env)!, inner);
    await expect(bindings.getProviderBinding(ORDER, ORDER)).rejects.toThrow('PAYPAL_LIVE_BINDING_REFUSED');
    expect(inner.getProviderBinding).not.toHaveBeenCalled();
  });

  it('requires unambiguous canonical HTTPS request metadata', () => {
    expect(payPalLiveRequestHost(new Headers({ host: HOST }))).toBeNull();
    expect(payPalLiveRequestHost(new Headers({ host: HOST, 'x-forwarded-proto': 'https' }))).toBe(HOST);
    expect(payPalLiveRequestHost(new Headers({ host: HOST }), new URL(`https://${HOST}/`))).toBe(HOST);
    expect(payPalLiveRequestHost(new Headers({ host: HOST, 'x-forwarded-proto': 'https' }), new URL(`https://${HOST}/`))).toBe(HOST);
    expect(payPalLiveRequestHost(new Headers({ host: HOST, 'x-forwarded-proto': 'https:' }), new URL(`https://${HOST}/`))).toBeNull();
    expect(payPalLiveRequestHost(new Headers({ host: HOST }), new URL(`http://${HOST}/`))).toBeNull();
    expect(payPalLiveRequestHost(new Headers({ host: HOST, 'x-forwarded-host': 'picnic.fan' }), new URL(`https://${HOST}/`))).toBeNull();
    expect(payPalLiveRequestHost(new Headers({ host: HOST, 'x-forwarded-proto': 'http' }), new URL(`https://${HOST}/`))).toBeNull();
  });
});
