import 'server-only';
import { closedPayPalCredentialResolver, type ChargeBindingSource, type PayPalCredentialResolver,
  type ProviderChargeBinding } from './orchestrator';

/**
 * Overseas PayPal SANDBOX scope for one Vercel Preview deployment.
 *
 * Every value is server-only and unset by default. The deployment part is open only when all of these hold:
 * - PAYPAL_OVERSEAS_SANDBOX_ENABLED is exactly 'true'.
 * - VERCEL_ENV is exactly 'preview'. Production, development and an unset value stay closed.
 * - VERCEL_GIT_COMMIT_REF is exactly PAYPAL_OVERSEAS_SANDBOX_GIT_REF.
 * - VERCEL_PROJECT_ID equals PAYPAL_OVERSEAS_SANDBOX_VERCEL_PROJECT_ID.
 * - NEXT_PUBLIC_SUPABASE_URL, PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL and SUPABASE_URL (read directly by the server
 *   catalog client, so it must be set) all equal the standard https URL of the isolated SANDBOX project. The
 *   production project and its custom domain never match.
 * - PAYPAL_SANDBOX_CREDENTIAL_BINDING and its secret are a valid pinned SANDBOX binding.
 * The request part needs one unambiguous Host (payPalSandboxRequestHost) equal to PAYPAL_OVERSEAS_SANDBOX_HOST.
 *
 * The scope grants no charge authority. Order, entry, claim and country decisions stay with the DB allowlist and gates.
 * It only decides whether this deployment may resolve the one pinned SANDBOX credential and show the purchase UI.
 */
type Env = Readonly<Record<string, string | undefined>>;
type HeaderSource = { get(name: string): string | null };

const PRODUCTION_SUPABASE_REF = 'xtijtefcycoeqludlngc';
const PRODUCTION_HOSTS: ReadonlySet<string> = new Set(['picnic.fan', 'www.picnic.fan']);
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PROJECT = /^prj_[A-Za-z0-9]{8,64}$/;
const REF = /^[A-Za-z][A-Za-z0-9._-]{0,127}$/;
const VERSION = /^[1-9][0-9]{0,18}$/;
const HASH = /^[0-9a-f]{64}$/;
const CLIENT_ID = /^[A-Za-z0-9._:-]{1,200}$/;
const SECRET = /^[\x21-\x7e]{1,8192}$/;
const BINDING_KEYS = ['provider', 'environment', 'credentialRef', 'bindingVersion', 'bindingHash', 'clientId'];
const MAX_BIGINT = BigInt('9223372036854775807');

/** The one Git branch whose Preview deployments may open the scope. */
export const PAYPAL_OVERSEAS_SANDBOX_GIT_REF = 'fix/web-payment-h1-pg15';
// The isolated overseas SANDBOX project. Only its standard https URL is accepted: no custom domain (production also
// answers on api.picnic.fan), no user information, port, path, query, fragment or trailing slash.
export const PAYPAL_OVERSEAS_SANDBOX_SUPABASE_REF = 'xbnqqoqgewyiyowfkiwd';
const ISOLATED_SUPABASE_URL = `https://${PAYPAL_OVERSEAS_SANDBOX_SUPABASE_REF}.supabase.co`;

function exact(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

function isolatedUrl(value: string | undefined): boolean {
  if (value !== ISOLATED_SUPABASE_URL) return false;
  try {
    // Defense in depth. The exact string match above already decides each of these.
    const url = new URL(value);
    return url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === ''
      && url.pathname === '/' && url.search === '' && url.hash === ''
      && url.hostname === `${PAYPAL_OVERSEAS_SANDBOX_SUPABASE_REF}.supabase.co`
      && !url.hostname.includes(PRODUCTION_SUPABASE_REF);
  } catch { return false; }
}

// Orders, auth and the service client use NEXT_PUBLIC_SUPABASE_URL. The server catalog client
// (utils/supabase-server-client.ts) uses SUPABASE_URL directly, with no fallback. So each of the three values must be
// the isolated URL itself. An unset or empty SUPABASE_URL closes the scope.
function isolatedDatabase(env: Env): boolean {
  return isolatedUrl(env.NEXT_PUBLIC_SUPABASE_URL) && isolatedUrl(env.PAYPAL_OVERSEAS_SANDBOX_SUPABASE_URL)
    && isolatedUrl(env.SUPABASE_URL);
}

type PinnedBinding = Readonly<{ credentialRef: string; bindingVersion: string; bindingHash: string; clientId: string;
  clientSecret: string }>;

/** Server env name of the pinned client secret. The secret never enters the binding JSON. */
export function payPalChargeSecretName(credentialRef: string): string {
  return `PAYPAL_CHARGE_SECRET__${credentialRef.toUpperCase().replace(/[^A-Z0-9]/g, '_')}__SANDBOX`;
}

function readPinnedBinding(env: Env): PinnedBinding | null {
  try {
    const raw = env.PAYPAL_SANDBOX_CREDENTIAL_BINDING;
    if (!raw || raw.length > 4096) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const d = value as Record<string, unknown>;
    if (Object.keys(d).length !== BINDING_KEYS.length || !BINDING_KEYS.every(key => Object.hasOwn(d, key))) return null;
    if (d.provider !== 'PAYPAL' || d.environment !== 'SANDBOX' || !exact(d.credentialRef, REF)
      || !exact(d.bindingVersion, VERSION) || BigInt(d.bindingVersion) > MAX_BIGINT || !exact(d.bindingHash, HASH)
      || !exact(d.clientId, CLIENT_ID)) return null;
    const clientSecret = env[payPalChargeSecretName(d.credentialRef)];
    if (!exact(clientSecret, SECRET)) return null;
    return Object.freeze({ credentialRef: d.credentialRef, bindingVersion: d.bindingVersion, bindingHash: d.bindingHash,
      clientId: d.clientId, clientSecret });
  } catch { return null; }
}

// The pinned binding of an open deployment, or null. Every caller below goes through this one gate.
function openPinnedBinding(env: Env): PinnedBinding | null {
  try {
    if (env.PAYPAL_OVERSEAS_SANDBOX_ENABLED !== 'true' || env.VERCEL_ENV !== 'preview'
      || env.VERCEL_GIT_COMMIT_REF !== PAYPAL_OVERSEAS_SANDBOX_GIT_REF
      || !exact(env.PAYPAL_OVERSEAS_SANDBOX_USER_ID, USER_ID)) return null;
    const project = env.PAYPAL_OVERSEAS_SANDBOX_VERCEL_PROJECT_ID;
    if (!exact(project, PROJECT) || env.VERCEL_PROJECT_ID !== project || !isolatedDatabase(env)) return null;
    return readPinnedBinding(env);
  } catch { return null; }
}

/** Deployment part of the scope. It reads no request value. */
export function isPayPalSandboxDeploymentOpen(env: Env = process.env): boolean {
  return openPinnedBinding(env) !== null;
}

/**
 * The one Host rule for routes, the storefront and the internal job. The raw Host header must be present and a plain
 * name. An X-Forwarded-Host header, when present, must be the same text. When the caller has a parsed URL host, it
 * must be the same text too. Any disagreement is ambiguous and returns null, which closes the scope.
 */
export function payPalSandboxRequestHost(headers: HeaderSource | null | undefined, urlHost?: string | null): string | null {
  try {
    const raw = headers?.get('host') ?? null;
    if (!exact(raw, HOST)) return null;
    const forwarded = headers?.get('x-forwarded-host') ?? null;
    if (forwarded !== null && forwarded !== raw) return null;
    if (urlHost !== undefined && urlHost !== raw) return null;
    return raw;
  } catch { return null; }
}

/** Exact host match. A port, a different case of a production host or a suffix does not match. */
export function isPayPalSandboxHost(host: string | null | undefined, env: Env = process.env): boolean {
  const pinned = env.PAYPAL_OVERSEAS_SANDBOX_HOST;
  if (typeof host !== 'string' || !exact(pinned, HOST) || PRODUCTION_HOSTS.has(pinned)) return false;
  return host === pinned;
}

/** The scope for one request: the deployment part and the exact host from payPalSandboxRequestHost. */
export function isPayPalOverseasSandboxOpen(host: string | null | undefined, env: Env = process.env): boolean {
  return isPayPalSandboxDeploymentOpen(env) && isPayPalSandboxHost(host, env);
}

/** The deployed trial has one account. The server checks the authenticated ID. */
export function isPayPalSandboxActor(userId: string | null | undefined, env: Env = process.env): boolean {
  return exact(env.PAYPAL_OVERSEAS_SANDBOX_USER_ID, USER_ID) && userId === env.PAYPAL_OVERSEAS_SANDBOX_USER_ID;
}

/**
 * Whether the storefront may advertise ordinary PayPal checkout. The scope must be open, the public SDK must be the
 * sandbox SDK, its public client ID must equal the pinned binding's client ID, and the policy version must be set.
 */
export function isPayPalOverseasStorefrontOpen(host: string | null | undefined, env: Env = process.env): boolean {
  const pinned = openPinnedBinding(env);
  return pinned !== null && isPayPalSandboxHost(host, env) && env.NEXT_PUBLIC_PAYPAL_ENV === 'sandbox'
    && env.NEXT_PUBLIC_PAYPAL_CLIENT_ID === pinned.clientId
    && typeof env.NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION === 'string' && env.NEXT_PUBLIC_WEB_PAYPAL_POLICY_VERSION.trim() !== '';
}

/** True only for a non-KR SANDBOX PayPal binding equal to the pinned binding of an open deployment. */
export function matchesPinnedSandboxBinding(binding: ProviderChargeBinding, env: Env = process.env): boolean {
  const pinned = openPinnedBinding(env);
  return pinned !== null && !!binding && binding.provider === 'PAYPAL' && binding.environment === 'SANDBOX'
    && typeof binding.billingCountry === 'string' && binding.billingCountry !== 'KR'
    && binding.credentialRef === pinned.credentialRef && binding.bindingVersion === pinned.bindingVersion
    && binding.bindingHash === pinned.bindingHash && binding.expectedPayPalClientId === pinned.clientId;
}

/**
 * Fail-closed resolver pinned to one configured SANDBOX binding. It returns the credential only for exactly that
 * provider, environment, credential reference, binding version and binding hash. The orchestrator then requires
 * the returned client ID to equal the DB binding's expected client ID. LIVE never resolves.
 * Outside the deployment scope, or with any invalid value, this is the closed resolver.
 */
export function createPinnedPayPalCredentialResolver(env: Env = process.env): PayPalCredentialResolver {
  const pinned = openPinnedBinding(env);
  if (!pinned) return closedPayPalCredentialResolver;
  return Object.freeze({
    async resolve(input: Parameters<PayPalCredentialResolver['resolve']>[0]) {
      if (!input || typeof input !== 'object' || input.signal?.aborted) return null;
      if (input.provider !== 'PAYPAL' || input.environment !== 'SANDBOX' || input.credentialRef !== pinned.credentialRef
        || input.bindingVersion !== pinned.bindingVersion || input.bindingHash !== pinned.bindingHash) return null;
      return { clientId: pinned.clientId, clientSecret: pinned.clientSecret };
    },
  });
}

/** A binding that the overseas scope refuses: KR billing, not SANDBOX, or not the pinned binding. */
export class SandboxBindingRefused extends Error {
  constructor() { super('PAYPAL_SANDBOX_BINDING_REFUSED'); }
}

/**
 * Binding source for the pinned resolver. A binding that is not the pinned non-KR SANDBOX binding fails as a binding
 * read, so no credential, token or provider request follows. NOT_FOUND and the other closed outcomes pass unchanged.
 */
export function overseasSandboxBindingSource(inner: ChargeBindingSource, env: Env = process.env): ChargeBindingSource {
  return {
    async getProviderBinding(actorUserId, orderId) {
      if (!isPayPalSandboxActor(actorUserId, env)) throw new SandboxBindingRefused();
      const binding = await inner.getProviderBinding(actorUserId, orderId);
      if ('kind' in binding) return binding;
      if (!matchesPinnedSandboxBinding(binding, env)) throw new SandboxBindingRefused();
      return binding;
    },
  };
}

/** Charge authority of one request or run: the closed pair outside the scope, the pinned pair inside it. */
export function payPalSandboxChargeAuthority(open: boolean, inner: ChargeBindingSource, env: Env = process.env):
  { credentials: PayPalCredentialResolver; bindings: ChargeBindingSource } {
  const credentials = open ? createPinnedPayPalCredentialResolver(env) : closedPayPalCredentialResolver;
  return credentials === closedPayPalCredentialResolver ? { credentials, bindings: inner }
    : { credentials, bindings: overseasSandboxBindingSource(inner, env) };
}
