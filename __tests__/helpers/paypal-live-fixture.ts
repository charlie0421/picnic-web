import { vi } from 'vitest';

const db = 'https://xtijtefcycoeqludlngc.supabase.co';
export const paypalLiveBindingHash = 'f'.repeat(64);

export function stubPayPalLiveEnvironment(actorUserId: string, overrides: Record<string, string | undefined> = {}) {
  const values = {
    VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main', VERCEL_PROJECT_ID: 'prj_SyntheticProject01',
    PAYPAL_OVERSEAS_LIVE_VERCEL_PROJECT_ID: 'prj_SyntheticProject01', PAYPAL_OVERSEAS_LIVE_ENABLED: 'true',
    PAYPAL_OVERSEAS_LIVE_USER_ID: actorUserId, NEXT_PUBLIC_SUPABASE_URL: db, SUPABASE_URL: db,
    NEXT_PUBLIC_PAYPAL_ENV: 'production', NEXT_PUBLIC_PAYPAL_CLIENT_ID: 'synthetic-live-client',
    NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION: 'policy-v1',
    PAYPAL_LIVE_CREDENTIAL_BINDING: JSON.stringify({ provider: 'PAYPAL', environment: 'LIVE', credentialRef: 'paypal.live',
      bindingVersion: '4', bindingHash: paypalLiveBindingHash, accountId: 'live-account', merchantId: 'live-merchant',
      clientId: 'synthetic-live-client' }),
    PAYPAL_CHARGE_SECRET__PAYPAL_LIVE__LIVE: 'fixture-live-secret', ...overrides,
  };
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
}
