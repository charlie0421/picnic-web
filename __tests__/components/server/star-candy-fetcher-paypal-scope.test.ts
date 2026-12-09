// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubPayPalLiveEnvironment } from '../../helpers/paypal-live-fixture';

// The storefront decides the PayPal advertisement on the server with the same Host rule as the routes, the pinned
// public SDK app and the isolated catalog URL. Catalog, reviewer and headers are fakes; every value is synthetic.
const HOST = 'paypal-sandbox.preview.example.invalid';
const DB = 'https://xbnqqoqgewyiyowfkiwd.supabase.co';
const fake = vi.hoisted(() => ({ headers: new Map<string, string>(), user: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' as string | null }));
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({
    data: { user: fake.user ? { id: fake.user } : null }, error: null,
  }) } }),
}));
vi.mock('next/headers', () => ({ headers: async () => ({ get: (name: string) => fake.headers.get(name) ?? null }) }));
vi.mock('@/lib/payment/portone-hosted/reviewer', () => ({ reviewerSession: async () => null }));
vi.mock('@/components/client/star-candy/StarCandyProductsPresenter', () => ({ StarCandyProductsPresenter: () => null }));
vi.mock('@/utils/supabase-server-client', () => {
  const query: Record<string, unknown> = {};
  for (const name of ['from', 'select', 'eq', 'not', 'or', 'order']) query[name] = () => query;
  query.limit = async () => ({ data: [{ id: 'STAR_100', web_price_usd: 1 }], error: null });
  return { default: async () => query };
});

function stubScope(patch: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = {
    PAYPAL_OVERSEAS_SANDBOX_ENABLED: 'true', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'fix/web-payment-h1-pg15',
    VERCEL_PROJECT_ID: 'prj_SyntheticProject01', PAYPAL_OVERSEAS_SANDBOX_VERCEL_PROJECT_ID: 'prj_SyntheticProject01',
    NEXT_PUBLIC_SUPABASE_URL: DB, PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: DB, SUPABASE_URL: DB, PAYPAL_OVERSEAS_SANDBOX_HOST: HOST,
    PAYPAL_OVERSEAS_SANDBOX_USER_ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    PAYPAL_SANDBOX_CREDENTIAL_BINDING: JSON.stringify({ provider: 'PAYPAL', environment: 'SANDBOX', credentialRef: 'paypal.sandbox',
      bindingVersion: '1', bindingHash: 'b'.repeat(64), clientId: 'synthetic-sandbox-client' }),
    PAYPAL_CHARGE_SECRET__PAYPAL_SANDBOX__SANDBOX: 'Q7pPriv-synthetic-sandbox-secret',
    NEXT_PUBLIC_PAYPAL_ENV: 'sandbox', NEXT_PUBLIC_PAYPAL_CLIENT_ID: 'synthetic-sandbox-client', NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION: 'policy-1',
    ...patch,
  };
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
}

async function storefrontProps(headers: Record<string, string>) {
  fake.headers = new Map(Object.entries(headers));
  const { default: Fetcher } = await import('@/components/server/star-candy/StarCandyProductsFetcher');
  const element = await Fetcher({}) as { props: { payPalSandboxActorId: unknown; payPalLiveCheckout: unknown; payPalLiveOnly: boolean } };
  return element.props;
}

const advertised = async (headers: Record<string, string>) => (await storefrontProps(headers)).payPalSandboxActorId;

beforeEach(() => { fake.user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; vi.stubGlobal('fetch', vi.fn(() => { throw new Error('UNEXPECTED_NETWORK'); })); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('storefront PayPal advertisement', () => {
  it('serializes only the LIVE buyer identity and public checkout configuration', async () => {
    stubPayPalLiveEnvironment(fake.user!);
    const props = await storefrontProps({ host: 'www.picnic.fan', 'x-forwarded-proto': 'https' });
    expect(props.payPalLiveOnly).toBe(true);
    expect(props.payPalLiveCheckout).toEqual({ actorUserId: fake.user, clientId: 'synthetic-live-client', policyVersion: 'policy-v1' });
    expect(JSON.stringify(props)).not.toMatch(/fixture-live-secret|live-account|live-merchant|bindingHash/);
  });

  it('does not serialize LIVE checkout configuration for a different session', async () => {
    stubPayPalLiveEnvironment('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    expect((await storefrontProps({ host: 'www.picnic.fan' })).payPalLiveCheckout).toBeUndefined();
  });

  it('advertises ordinary PayPal only inside the scope with the pinned public app', async () => {
    stubScope();
    expect(await advertised({ host: HOST })).toBe(fake.user);
  });

  it.each([null, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'])('hides checkout for session %s', async (actor) => {
    stubScope();
    fake.user = actor;
    expect(await advertised({ host: HOST })).toBeUndefined();
  });

  it.each([
    // The catalog client reads SUPABASE_URL directly. A missing value is not replaced by the public URL.
    ['an empty server catalog URL', { host: HOST }, { SUPABASE_URL: '' }],
    ['an unset server catalog URL', { host: HOST }, { SUPABASE_URL: undefined }],
    ['no Host', {}, {}],
    ['another Host', { host: 'www.picnic.fan' }, {}],
    ['a forwarded host that differs', { host: HOST, 'x-forwarded-host': 'www.picnic.fan' }, {}],
    ['two Host values', { host: HOST + ', www.picnic.fan' }, {}],
    ['a public app that is not the pinned app', { host: HOST }, { NEXT_PUBLIC_PAYPAL_CLIENT_ID: 'other-client' }],
    ['the production SDK', { host: HOST }, { NEXT_PUBLIC_PAYPAL_ENV: 'production' }],
    ['a blank policy', { host: HOST }, { NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION: ' ' }],
    ['a server catalog on the production custom domain', { host: HOST }, { SUPABASE_URL: 'https://api.picnic.fan' }],
    ['a server catalog on another project', { host: HOST }, { SUPABASE_URL: 'https://other-db.example.invalid' }],
    ['another Git branch', { host: HOST }, { VERCEL_GIT_COMMIT_REF: 'main' }],
    ['a production deployment', { host: HOST }, { VERCEL_ENV: 'production' }],
  ] as const)('does not advertise with %s', async (_label, headers, patch) => {
    stubScope(patch);
    expect(await advertised(headers)).toBeUndefined();
  });
});
