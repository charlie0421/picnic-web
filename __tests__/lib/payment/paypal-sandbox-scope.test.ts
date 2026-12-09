// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { closedPayPalCredentialResolver, type ChargeBindingSource, type ProviderChargeBinding } from '@/lib/payment/paypal-charge/orchestrator';
import {
  createPinnedPayPalCredentialResolver, isPayPalOverseasSandboxOpen, isPayPalOverseasStorefrontOpen, isPayPalSandboxDeploymentOpen,
  isPayPalSandboxHost, matchesPinnedSandboxBinding, overseasSandboxBindingSource, payPalChargeSecretName,
  payPalSandboxChargeAuthority, payPalSandboxRequestHost, SandboxBindingRefused,
} from '@/lib/payment/paypal-charge/sandbox-scope';

// Every value is a synthetic fixture passed as an explicit env object. No case reads process.env.
const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HOST = 'paypal-sandbox.preview.example.invalid';
// The configured isolated SANDBOX project URL. Fetch is never called in this file.
const DB = 'https://xbnqqoqgewyiyowfkiwd.supabase.co';
const PROJECT = 'prj_SyntheticProject01';
const HASH = 'b'.repeat(64);
const SECRET = 'Q7pPriv-synthetic-sandbox-secret';
const BINDING = { provider: 'PAYPAL', environment: 'SANDBOX', credentialRef: 'paypal.sandbox.overseas', bindingVersion: '3',
  bindingHash: HASH, clientId: 'synthetic-sandbox-client' };
const env = (patch: Record<string, string | undefined> = {}): Record<string, string | undefined> => ({
  PAYPAL_OVERSEAS_SANDBOX_ENABLED: 'true', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'fix/web-payment-h1-pg15',
  VERCEL_PROJECT_ID: PROJECT, PAYPAL_OVERSEAS_SANDBOX_VERCEL_PROJECT_ID: PROJECT, NEXT_PUBLIC_SUPABASE_URL: DB,
  PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: DB, SUPABASE_URL: DB, PAYPAL_OVERSEAS_SANDBOX_HOST: HOST, PAYPAL_OVERSEAS_SANDBOX_USER_ID: ACCOUNT,
  PAYPAL_SANDBOX_CREDENTIAL_BINDING: JSON.stringify(BINDING), PAYPAL_CHARGE_SECRET__PAYPAL_SANDBOX_OVERSEAS__SANDBOX: SECRET,
  NEXT_PUBLIC_PAYPAL_ENV: 'sandbox', NEXT_PUBLIC_PAYPAL_CLIENT_ID: BINDING.clientId, NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION: 'policy-1',
  ...patch,
});
const request = (patch: Record<string, unknown> = {}) => ({ provider: 'PAYPAL' as const, environment: 'SANDBOX' as const,
  credentialRef: BINDING.credentialRef, bindingVersion: BINDING.bindingVersion, bindingHash: HASH, ...patch }) as never;
const headers = (values: Record<string, string>) => new Headers(values);

describe('overseas PayPal SANDBOX deployment scope', () => {
  it('opens only with every explicit value and the exact host', () => {
    expect(isPayPalSandboxDeploymentOpen(env())).toBe(true);
    expect(isPayPalOverseasSandboxOpen(HOST, env())).toBe(true);
  });

  it('stays closed with an empty environment (default off)', () => {
    expect(isPayPalSandboxDeploymentOpen({})).toBe(false);
    expect(isPayPalOverseasSandboxOpen(HOST, {})).toBe(false);
  });

  it('opens only with the exact isolated server catalog URL, the public URL and the pinned URL', () => {
    expect(isPayPalSandboxDeploymentOpen(env({ SUPABASE_URL: DB, NEXT_PUBLIC_SUPABASE_URL: DB, PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: DB })))
      .toBe(true);
    expect(isPayPalOverseasStorefrontOpen(HOST, env())).toBe(true);
    expect(createPinnedPayPalCredentialResolver(env())).not.toBe(closedPayPalCredentialResolver);
  });

  it.each([
    // The catalog client (utils/supabase-server-client.ts) reads SUPABASE_URL directly and has no fallback.
    ['an unset server catalog URL', { SUPABASE_URL: undefined }],
    ['an empty server catalog URL', { SUPABASE_URL: '' }],
    ['an unset public URL', { NEXT_PUBLIC_SUPABASE_URL: undefined }],
    ['an empty public URL', { NEXT_PUBLIC_SUPABASE_URL: '' }],
    ['an empty pinned database', { PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: '' }],
    ['flag unset', { PAYPAL_OVERSEAS_SANDBOX_ENABLED: undefined }],
    ['flag not exactly true', { PAYPAL_OVERSEAS_SANDBOX_ENABLED: 'TRUE' }],
    ['production deployment', { VERCEL_ENV: 'production' }],
    ['development deployment', { VERCEL_ENV: 'development' }],
    ['no deployment stage', { VERCEL_ENV: undefined }],
    ['another Git branch', { VERCEL_GIT_COMMIT_REF: 'fix/paypal-overseas-preview' }],
    ['the main branch', { VERCEL_GIT_COMMIT_REF: 'main' }],
    ['no Git branch', { VERCEL_GIT_COMMIT_REF: undefined }],
    ['a branch with a suffix', { VERCEL_GIT_COMMIT_REF: 'fix/web-payment-h1-pg15-x' }],
    ['another project', { VERCEL_PROJECT_ID: 'prj_OtherProject0001' }],
    ['no pinned project', { PAYPAL_OVERSEAS_SANDBOX_VERCEL_PROJECT_ID: undefined, VERCEL_PROJECT_ID: undefined }],
    ['malformed pinned project', { PAYPAL_OVERSEAS_SANDBOX_VERCEL_PROJECT_ID: 'x', VERCEL_PROJECT_ID: 'x' }],
    ['another database', { NEXT_PUBLIC_SUPABASE_URL: 'https://other-db.example.invalid' }],
    ['no pinned database', { PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: undefined }],
    ['a pinned database that differs', { PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: 'https://other-db.example.invalid' }],
    ['a server catalog on the production custom domain', { SUPABASE_URL: 'https://api.picnic.fan' }],
    ['a server catalog on the production project', { SUPABASE_URL: 'https://xtijtefcycoeqludlngc.supabase.co' }],
    ['a server catalog with a trailing slash', { SUPABASE_URL: DB + '/' }],
    ['no pinned binding', { PAYPAL_SANDBOX_CREDENTIAL_BINDING: undefined }],
    ...([
      ['another project that both values name', 'https://other-db.example.invalid'],
      ['plain http', 'http://xbnqqoqgewyiyowfkiwd.supabase.co'],
      ['the production project', 'https://xtijtefcycoeqludlngc.supabase.co'],
      ['the production custom domain', 'https://api.picnic.fan'],
      ['user information', 'https://user:pass@xbnqqoqgewyiyowfkiwd.supabase.co'],
      ['a user name only', 'https://user@xbnqqoqgewyiyowfkiwd.supabase.co'],
      ['an explicit port', 'https://xbnqqoqgewyiyowfkiwd.supabase.co:443'],
      ['another port', 'https://xbnqqoqgewyiyowfkiwd.supabase.co:8443'],
      ['a path', 'https://xbnqqoqgewyiyowfkiwd.supabase.co/rest'],
      ['a trailing slash', 'https://xbnqqoqgewyiyowfkiwd.supabase.co/'],
      ['a query', 'https://xbnqqoqgewyiyowfkiwd.supabase.co?x=1'],
      ['a fragment', 'https://xbnqqoqgewyiyowfkiwd.supabase.co#x'],
      ['uppercase letters', 'https://XBNQQOQGEWYIYOWFKIWD.supabase.co'],
      ['a suffix domain', 'https://xbnqqoqgewyiyowfkiwd.supabase.co.evil.example'],
      ['a prefix label', 'https://x.xbnqqoqgewyiyowfkiwd.supabase.co'],
      ['surrounding space', ' https://xbnqqoqgewyiyowfkiwd.supabase.co'],
    ] as const).map(([label, url]) => [`every database value set to ${label}`,
      { NEXT_PUBLIC_SUPABASE_URL: url, PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: url, SUPABASE_URL: url }] as const),
  ])('fails closed with %s', (_label, patch) => {
    expect(isPayPalSandboxDeploymentOpen(env(patch))).toBe(false);
    expect(isPayPalOverseasSandboxOpen(HOST, env(patch))).toBe(false);
    expect(isPayPalOverseasStorefrontOpen(HOST, env(patch))).toBe(false);
    expect(createPinnedPayPalCredentialResolver(env(patch))).toBe(closedPayPalCredentialResolver);
  });

  it.each([null, undefined, '', 'www.picnic.fan', HOST + ':443', HOST.toUpperCase(), 'x.' + HOST, HOST + '.evil.example'])
    ('refuses request host %j', host => {
      expect(isPayPalOverseasSandboxOpen(host, env())).toBe(false);
    });

  it.each(['picnic.fan', 'www.picnic.fan', 'Preview.Example.Invalid', 'preview', 'https://' + HOST, undefined])
    ('refuses pinned host %j even when the request host matches it', pinned => {
      expect(isPayPalSandboxHost(pinned ?? null, env({ PAYPAL_OVERSEAS_SANDBOX_HOST: pinned }))).toBe(false);
    });
});

describe('one Host rule', () => {
  it('returns the raw Host when the URL host and any forwarded host are the same text', () => {
    expect(payPalSandboxRequestHost(headers({ host: HOST }), HOST)).toBe(HOST);
    expect(payPalSandboxRequestHost(headers({ host: HOST, 'x-forwarded-host': HOST }), HOST)).toBe(HOST);
    expect(payPalSandboxRequestHost(headers({ host: HOST }))).toBe(HOST);
  });

  it.each([
    ['no Host header', {}, HOST],
    ['an empty Host header', { host: '' }, HOST],
    ['a URL host that differs', { host: HOST }, 'www.picnic.fan'],
    ['a URL host with a port', { host: HOST }, HOST + ':443'],
    ['an unreadable URL', { host: HOST }, null],
    ['a Host header with a port', { host: HOST + ':443' }, HOST + ':443'],
    ['an uppercase Host header', { host: HOST.toUpperCase() }, HOST.toUpperCase()],
    ['two Host values', { host: HOST + ', www.picnic.fan' }, HOST],
    ['a forwarded host that differs', { host: HOST, 'x-forwarded-host': 'www.picnic.fan' }, HOST],
    ['a forwarded host list', { host: HOST, 'x-forwarded-host': HOST + ', ' + HOST }, HOST],
  ] as const)('returns no host with %s', (_label, values, urlHost) => {
    const host = payPalSandboxRequestHost(headers(values as Record<string, string>), urlHost);
    expect(host).toBeNull();
    expect(isPayPalOverseasSandboxOpen(host, env())).toBe(false);
  });

  it('returns no host without headers', () => {
    expect(payPalSandboxRequestHost(null, HOST)).toBeNull();
    expect(payPalSandboxRequestHost(undefined)).toBeNull();
  });
});

describe('storefront advertising', () => {
  it('opens only when the public sandbox app equals the pinned app and the policy is set', () => {
    expect(isPayPalOverseasStorefrontOpen(HOST, env())).toBe(true);
  });

  it.each([
    ['another public app', { NEXT_PUBLIC_PAYPAL_CLIENT_ID: 'other-client' }],
    ['no public app', { NEXT_PUBLIC_PAYPAL_CLIENT_ID: undefined }],
    ['the production SDK', { NEXT_PUBLIC_PAYPAL_ENV: 'production' }],
    ['no SDK environment', { NEXT_PUBLIC_PAYPAL_ENV: undefined }],
    ['no policy', { NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION: undefined }],
    ['a blank policy', { NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION: '  ' }],
  ])('stays closed with %s', (_label, patch) => {
    expect(isPayPalOverseasStorefrontOpen(HOST, env(patch))).toBe(false);
  });

  it('stays closed for another host', () => {
    expect(isPayPalOverseasStorefrontOpen('www.picnic.fan', env())).toBe(false);
    expect(isPayPalOverseasStorefrontOpen(null, env())).toBe(false);
  });
});

describe('pinned SANDBOX credential resolver', () => {
  it('names the secret from the credential reference', () => {
    expect(payPalChargeSecretName('paypal.sandbox.overseas')).toBe('PAYPAL_CHARGE_SECRET__PAYPAL_SANDBOX_OVERSEAS__SANDBOX');
  });

  it('resolves only the exact pinned binding', async () => {
    const resolver = createPinnedPayPalCredentialResolver(env());
    expect(resolver).not.toBe(closedPayPalCredentialResolver);
    await expect(resolver.resolve(request())).resolves.toEqual({ clientId: BINDING.clientId, clientSecret: SECRET });
  });

  it.each([
    ['LIVE', { environment: 'LIVE' }], ['another provider', { provider: 'PORTONE' }],
    ['another reference', { credentialRef: 'paypal.sandbox.other' }], ['another version', { bindingVersion: '4' }],
    ['another hash', { bindingHash: 'c'.repeat(64) }],
  ])('returns no credential for %s', async (_label, patch) => {
    await expect(createPinnedPayPalCredentialResolver(env()).resolve(request(patch))).resolves.toBeNull();
  });

  it('returns no credential after cancellation', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(createPinnedPayPalCredentialResolver(env()).resolve(request({ signal: controller.signal }))).resolves.toBeNull();
  });

  it.each([
    ['no binding', { PAYPAL_SANDBOX_CREDENTIAL_BINDING: undefined }],
    ['malformed JSON', { PAYPAL_SANDBOX_CREDENTIAL_BINDING: '{' }],
    ['LIVE binding', { PAYPAL_SANDBOX_CREDENTIAL_BINDING: JSON.stringify({ ...BINDING, environment: 'LIVE' }) }],
    ['extra key', { PAYPAL_SANDBOX_CREDENTIAL_BINDING: JSON.stringify({ ...BINDING, clientSecret: SECRET }) }],
    ['missing hash', { PAYPAL_SANDBOX_CREDENTIAL_BINDING: JSON.stringify({ ...BINDING, bindingHash: undefined }) }],
    ['uppercase hash', { PAYPAL_SANDBOX_CREDENTIAL_BINDING: JSON.stringify({ ...BINDING, bindingHash: 'B'.repeat(64) }) }],
    ['zero version', { PAYPAL_SANDBOX_CREDENTIAL_BINDING: JSON.stringify({ ...BINDING, bindingVersion: '0' }) }],
    ['oversized version', { PAYPAL_SANDBOX_CREDENTIAL_BINDING: JSON.stringify({ ...BINDING, bindingVersion: '9223372036854775808' }) }],
    ['no secret', { PAYPAL_CHARGE_SECRET__PAYPAL_SANDBOX_OVERSEAS__SANDBOX: undefined }],
    ['secret with a space', { PAYPAL_CHARGE_SECRET__PAYPAL_SANDBOX_OVERSEAS__SANDBOX: 'a b' }],
  ])('stays closed with %s', (_label, patch) => {
    expect(createPinnedPayPalCredentialResolver(env(patch))).toBe(closedPayPalCredentialResolver);
    expect(isPayPalSandboxDeploymentOpen(env(patch))).toBe(false);
  });

  it('ignores legacy PayPal env names', () => {
    expect(createPinnedPayPalCredentialResolver({ PAYPAL_CLIENT_ID: 'legacy', PAYPAL_CLIENT_SECRET: 'legacy-secret',
      NEXT_PUBLIC_PAYPAL_CLIENT_ID: 'legacy' })).toBe(closedPayPalCredentialResolver);
  });
});

describe('pinned SANDBOX binding', () => {
  const binding = (patch: Partial<ProviderChargeBinding> = {}): ProviderChargeBinding => ({ orderId: 'o', contextId: 'c',
    provider: 'PAYPAL', environment: 'SANDBOX', billingCountry: 'US', scope: { account_id: 'a', merchant_id: 'm' },
    bindingId: 'b', bindingVersion: '3', bindingHash: HASH, credentialRef: BINDING.credentialRef,
    expectedPayPalClientId: BINDING.clientId, ...patch });
  const source = (value: Awaited<ReturnType<ChargeBindingSource['getProviderBinding']>>): ChargeBindingSource =>
    ({ getProviderBinding: vi.fn().mockResolvedValue(value) });
  const REFUSED: Array<[string, Partial<ProviderChargeBinding>]> = [
    ['KR billing', { billingCountry: 'KR' }], ['a LIVE binding', { environment: 'LIVE' }],
    ['another credential reference', { credentialRef: 'paypal.sandbox.other' }], ['another version', { bindingVersion: '4' }],
    ['another hash', { bindingHash: 'c'.repeat(64) }], ['another expected app', { expectedPayPalClientId: 'other-client' }],
  ];

  it('matches only the pinned non-KR SANDBOX binding of an open deployment', () => {
    expect(matchesPinnedSandboxBinding(binding(), env())).toBe(true);
    expect(matchesPinnedSandboxBinding(binding(), env({ VERCEL_ENV: 'production' }))).toBe(false);
    for (const [, patch] of REFUSED) expect(matchesPinnedSandboxBinding(binding(patch), env())).toBe(false);
  });

  it('passes a pinned binding and the closed outcomes unchanged', async () => {
    await expect(overseasSandboxBindingSource(source(binding()), env()).getProviderBinding(ACCOUNT, 'o')).resolves.toEqual(binding());
    await expect(overseasSandboxBindingSource(source({ kind: 'NOT_FOUND' }), env()).getProviderBinding(ACCOUNT, 'o'))
      .resolves.toEqual({ kind: 'NOT_FOUND' });
  });

  it.each(REFUSED)('fails the binding read for %s', async (_label, patch) => {
    await expect(overseasSandboxBindingSource(source(binding(patch)), env()).getProviderBinding(ACCOUNT, 'o'))
      .rejects.toBeInstanceOf(SandboxBindingRefused);
  });

  it('keeps the closed pair and the original binding source outside the scope', () => {
    const inner = source(binding());
    expect(payPalSandboxChargeAuthority(false, inner, env())).toEqual({ credentials: closedPayPalCredentialResolver, bindings: inner });
    expect(payPalSandboxChargeAuthority(true, inner, env({ VERCEL_ENV: 'production' })))
      .toEqual({ credentials: closedPayPalCredentialResolver, bindings: inner });
    const open = payPalSandboxChargeAuthority(true, inner, env());
    expect(open.credentials).not.toBe(closedPayPalCredentialResolver);
    expect(open.bindings).not.toBe(inner);
  });
});
