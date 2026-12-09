import 'server-only';
import type { ChargeBindingSource, PayPalCredentialResolver, ProviderChargeBinding } from './orchestrator';
import { payPalSandboxRequestHost } from './sandbox-scope';

type Env = Readonly<Record<string, string | undefined>>;
type HeadersSource = { get(name: string): string | null };

const HOST = 'www.picnic.fan';
const PRODUCTION_DATABASES = ['https://xtijtefcycoeqludlngc.supabase.co', 'https://api.picnic.fan'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PROJECT = /^prj_[A-Za-z0-9]{8,64}$/;
const REF = /^[A-Za-z][A-Za-z0-9._-]{0,127}$/;
const VERSION = /^[1-9][0-9]{0,18}$/;
const HASH = /^[0-9a-f]{64}$/;
const SCOPE_ID = /^[A-Za-z0-9._:-]{1,200}$/;
const CLIENT_ID = /^[A-Za-z0-9_-]{1,200}$/;
const SECRET = /^[\x21-\x7e]{1,8192}$/;
const BINDING_KEYS = ['provider', 'environment', 'credentialRef', 'bindingVersion', 'bindingHash', 'accountId', 'merchantId', 'clientId'];

type PinnedLiveBinding = Readonly<{ credentialRef: string; bindingVersion: string; bindingHash: string;
  accountId: string; merchantId: string; clientId: string; clientSecret: string }>;
type LiveScope = Readonly<{ actorUserId: string; binding: PinnedLiveBinding;
  checkout: Readonly<{ clientId: string; policyVersion: string }> | null }>;

function exact(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

function isProductionDatabase(url: string | undefined): boolean {
  return PRODUCTION_DATABASES.some(known => url === known);
}

export function usesPayPalProductionDatabase(): boolean {
  return isProductionDatabase(process.env.NEXT_PUBLIC_SUPABASE_URL);
}

export function payPalLiveRequestHost(headers: HeadersSource, url?: { host: string; protocol: string }): string | null {
  const host = payPalSandboxRequestHost(headers, url?.host);
  const forwardedProto = headers.get('x-forwarded-proto');
  return host === HOST && (url === undefined || url.protocol === 'https:')
    && (forwardedProto === null || forwardedProto === 'https') ? host : null;
}

function readBinding(env: Env): PinnedLiveBinding | null {
  const raw = env.PAYPAL_LIVE_CREDENTIAL_BINDING;
  if (!raw || raw.length > 4096) return null;
  try {
    const data = JSON.parse(raw) as Record<string, unknown> | null;
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== BINDING_KEYS.length
      || !BINDING_KEYS.every(key => Object.hasOwn(data, key))) return null;
    const { credentialRef, bindingVersion, bindingHash, accountId, merchantId, clientId } = data;
    if (data.provider !== 'PAYPAL' || data.environment !== 'LIVE' || !exact(credentialRef, REF)
      || !exact(bindingVersion, VERSION) || BigInt(bindingVersion) > BigInt('9223372036854775807')
      || !exact(bindingHash, HASH) || !exact(accountId, SCOPE_ID) || !exact(merchantId, SCOPE_ID)
      || !exact(clientId, CLIENT_ID)) return null;
    const clientSecret = env[`PAYPAL_CHARGE_SECRET__${credentialRef.toUpperCase().replace(/[^A-Z0-9]/g, '_')}__LIVE`];
    return exact(clientSecret, SECRET) ? { credentialRef, bindingVersion, bindingHash, accountId, merchantId, clientId, clientSecret } : null;
  } catch { return null; }
}

// The deployment and immutable pins are shared by purchase and recovery. Closing purchase leaves recovery available.
export function readPayPalLiveScope(host: string | null, env: Env = process.env): LiveScope | null {
  const actorUserId = env.PAYPAL_OVERSEAS_LIVE_USER_ID;
  const project = env.PAYPAL_OVERSEAS_LIVE_VERCEL_PROJECT_ID;
  if (host !== HOST || env.VERCEL_ENV !== 'production' || env.VERCEL_GIT_COMMIT_REF !== 'main'
    || !exact(project, PROJECT) || env.VERCEL_PROJECT_ID !== project || !isProductionDatabase(env.NEXT_PUBLIC_SUPABASE_URL)
    || !isProductionDatabase(env.SUPABASE_URL) || !exact(actorUserId, UUID)) return null;
  const binding = readBinding(env);
  if (!binding) return null;
  const policyVersion = env.NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION?.trim();
  const checkout = env.PAYPAL_OVERSEAS_LIVE_ENABLED === 'true' && env.NEXT_PUBLIC_PAYPAL_ENV === 'production'
    && env.NEXT_PUBLIC_PAYPAL_CLIENT_ID === binding.clientId && policyVersion
    ? { clientId: binding.clientId, policyVersion } : null;
  return { actorUserId, binding, checkout };
}

function matchesPin(binding: ProviderChargeBinding, pin: PinnedLiveBinding): boolean {
  return binding.provider === 'PAYPAL' && binding.environment === 'LIVE' && exact(binding.billingCountry, /^[A-Z]{2}$/)
    && binding.billingCountry !== 'KR' && binding.credentialRef === pin.credentialRef && binding.bindingVersion === pin.bindingVersion
    && binding.bindingHash === pin.bindingHash && binding.scope.account_id === pin.accountId
    && binding.scope.merchant_id === pin.merchantId && binding.expectedPayPalClientId === pin.clientId;
}

export function payPalLiveChargeAuthority(scope: LiveScope, source: ChargeBindingSource):
  { bindings: ChargeBindingSource; credentials: PayPalCredentialResolver } {
  const pin = scope.binding;
  return {
    bindings: {
      async getProviderBinding(actorUserId, orderId) {
        if (actorUserId !== scope.actorUserId) throw new Error('PAYPAL_LIVE_BINDING_REFUSED');
        const binding = await source.getProviderBinding(actorUserId, orderId);
        if (!('kind' in binding) && !matchesPin(binding, pin)) throw new Error('PAYPAL_LIVE_BINDING_REFUSED');
        return binding;
      },
    },
    credentials: {
      async resolve(input) {
        if (input.signal?.aborted || input.provider !== 'PAYPAL' || input.environment !== 'LIVE'
          || input.credentialRef !== pin.credentialRef || input.bindingVersion !== pin.bindingVersion
          || input.bindingHash !== pin.bindingHash) return null;
        return { clientId: pin.clientId, clientSecret: pin.clientSecret };
      },
    },
  };
}
