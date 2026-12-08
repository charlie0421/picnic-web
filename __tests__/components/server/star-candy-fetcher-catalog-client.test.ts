// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

// The storefront uses the real catalog client (utils/supabase-server-client.ts), which reads SUPABASE_URL directly.
// Only the request headers, the reviewer lookup and the presenter are fakes. Every value is synthetic, and global
// fetch answers locally: no request leaves the process.
const ACTOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HOST = 'paypal-sandbox.preview.example.invalid';
const DB = 'https://xbnqqoqgewyiyowfkiwd.supabase.co';
const ANON_KEY = 'Q7pPriv-synthetic-anon-key';
const SANDBOX_SECRET = 'Q7pPriv-synthetic-sandbox-secret';
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: HOST }),
  // Outside a request scope: the catalog client continues without cookies.
  cookies: async () => { throw new Error('FIXTURE_NO_REQUEST_SCOPE'); },
}));
vi.mock('react', async original => ({ ...(await original<typeof import('react')>()), cache: (fn: unknown) => fn }));
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: ACTOR } }, error: null }) } }),
}));
vi.mock('@/lib/payment/portone-hosted/reviewer', () => ({ reviewerSession: async () => null }));
vi.mock('@/components/client/star-candy/StarCandyProductsPresenter', () => ({ StarCandyProductsPresenter: () => null }));

type Props = { products: unknown[]; error: string | null; payPalSandboxActorId?: string };
const PRODUCT = { id: 'STAR_100', product_type: 'consumable', star_candy: 100, web_price_usd: 1, web_price_krw: null };
let fetcher: Mock<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>;

function stubScope(patch: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = {
    PAYPAL_OVERSEAS_SANDBOX_ENABLED: 'true', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'fix/web-payment-h1-pg15',
    VERCEL_PROJECT_ID: 'prj_SyntheticProject01', PAYPAL_OVERSEAS_SANDBOX_VERCEL_PROJECT_ID: 'prj_SyntheticProject01',
    NEXT_PUBLIC_SUPABASE_URL: DB, PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL: DB, SUPABASE_URL: DB, SUPABASE_ANON_KEY: ANON_KEY,
    PAYPAL_OVERSEAS_SANDBOX_HOST: HOST, PAYPAL_OVERSEAS_SANDBOX_USER_ID: ACTOR,
    PAYPAL_SANDBOX_CREDENTIAL_BINDING: JSON.stringify({ provider: 'PAYPAL', environment: 'SANDBOX', credentialRef: 'paypal.sandbox',
      bindingVersion: '1', bindingHash: 'b'.repeat(64), clientId: 'synthetic-sandbox-client' }),
    PAYPAL_CHARGE_SECRET__PAYPAL_SANDBOX__SANDBOX: SANDBOX_SECRET,
    NEXT_PUBLIC_PAYPAL_ENV: 'sandbox', NEXT_PUBLIC_PAYPAL_CLIENT_ID: 'synthetic-sandbox-client', NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION: 'policy-1',
    ...patch,
  };
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
}

async function render(): Promise<Props> {
  const { default: Fetcher } = await import('@/components/server/star-candy/StarCandyProductsFetcher');
  return (await Fetcher({}) as { props: Props }).props;
}

async function constructionMessage(): Promise<string> {
  const { createClient } = await import('@/utils/supabase-server-client');
  try { await createClient(); } catch (failure) { return failure instanceof Error ? failure.message : String(failure); }
  throw new Error('FIXTURE_EXPECTED_CONSTRUCTION_FAILURE');
}

beforeEach(() => {
  fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify([PRODUCT]), { status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' } }));
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('storefront with the real catalog client', () => {
  it('reads the catalog from the exact SUPABASE_URL and advertises PayPal inside the scope', async () => {
    stubScope();
    const props = await render();
    expect(props.error).toBeNull();
    expect(props.products).toEqual([PRODUCT]);
    expect(props.payPalSandboxActorId).toBe(ACTOR);
    expect(fetcher).toHaveBeenCalled();
    const target = fetcher.mock.calls[0][0];
    expect(String(target instanceof Request ? target.url : target).startsWith(DB + '/rest/v1/products')).toBe(true);
  });

  it.each([
    ['an unset server catalog URL', { SUPABASE_URL: undefined }, false],
    ['an empty server catalog URL', { SUPABASE_URL: '' }, false],
    // The scope does not read the catalog key, so only the catalog state changes here.
    ['an unset catalog key', { SUPABASE_ANON_KEY: undefined }, null],
  ] as const)('shows the unavailable state when the client cannot be constructed with %s', async (_label, patch, advertised) => {
    stubScope(patch);
    // The real client construction fails. The public URL is not used in its place.
    const raw = await constructionMessage();
    const props = await render();
    expect(props.products).toEqual([]);
    expect(typeof props.error).toBe('string');
    expect(props.error).not.toBe('');
    if (advertised !== null) expect(props.payPalSandboxActorId).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
    // No raw error text, configuration name or secret reaches the product UI.
    const shown = JSON.stringify(props);
    expect(shown).not.toContain(raw);
    for (const leak of ['Q7pPriv', 'supabase', 'SUPABASE', 'URL', 'Key', DB]) expect(shown).not.toContain(leak);
  });

  it('keeps the shared catalog client strict: no fallback to the public URL', async () => {
    stubScope({ SUPABASE_URL: undefined });
    const { createClient } = await import('@/utils/supabase-server-client');
    await expect(createClient()).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
