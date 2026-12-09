import 'server-only';
import { createClient } from '@supabase/supabase-js';
import type { NextRequest } from 'next/server';

import { ADMIN_FLAG_COLUMNS, isAdminProfile } from '@/lib/auth/is-admin';
import { isReviewAccount } from '@/lib/payment/portone-hosted/access';
import { isServerOrderUuid } from '@/lib/payment/server-order';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { logSafeError, logSafeWarn } from '@/utils/log-safe-error';
import { createRpcChargeBindingSource } from './binding-source';
import { payPalLiveChargeAuthority, payPalLiveRequestHost, readPayPalLiveScope, usesPayPalProductionDatabase } from './live-scope';
import {
  capturePayPalOrder, ensurePayPalProviderOrder, getPayPalChargeStatus, hasPayPalSubmissionRecovery,
  reconcilePayPalOrder, toPayPalChargeBrowserDto, type PayPalChargeDeps, type PayPalChargeOutcome,
} from './orchestrator';
import { createRpcProviderEntryGate } from './provider-entry';
import { createWebPaymentChargeRepository } from './repository';
import { isPayPalOverseasSandboxOpen, isPayPalSandboxActor, matchesPinnedSandboxBinding, payPalSandboxChargeAuthority, payPalSandboxRequestHost,
  SandboxBindingRefused } from './sandbox-scope';
import { createPayPalFetchTransport } from './transport';

type Action = 'provider-order' | 'capture' | 'reconcile' | 'status';
type OrderInput = { actorUserId: string; orderId: string; recoveryOnly?: boolean };

const authRejectionStatuses = new Set([400, 401, 403]);
const outcomeStatuses: Partial<Record<PayPalChargeOutcome['kind'], number>> = {
  BLOCKED: 409, NOT_FOUND: 404, UNAVAILABLE: 503,
};

function respond(body: object, status = 200): Response {
  return Response.json(body, {
    status, headers: { 'Cache-Control': 'private, no-store, max-age=0', Vary: 'Cookie, Authorization' },
  });
}

function allowedOrigin(request: NextRequest, post: boolean): boolean {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return false;
  return origin === request.nextUrl.origin || (!post && origin === null);
}

async function readJsonText(request: NextRequest): Promise<string | null> {
  const media = request.headers.get('content-type');
  if (!media || !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(media)
    || request.headers.has('content-encoding') || !request.body) return null;

  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > 4096) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    void reader.cancel().catch(() => undefined);
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function postInput(request: NextRequest, action: Action): Promise<{ approved: string } | null> {
  const text = await readJsonText(request);
  if (text === null) return null;
  // Match the exact wire shape so duplicate keys and escapes cannot change which ID is approved.
  if (action !== 'capture') return /^[ \t\r\n]*\{[ \t\r\n]*\}[ \t\r\n]*$/.test(text) ? { approved: '' } : null;
  const id = /^[ \t\r\n]*\{[ \t\r\n]*"approvedProviderOrderId"[ \t\r\n]*:[ \t\r\n]*"([A-Z0-9]{1,36})"[ \t\r\n]*\}[ \t\r\n]*$/.exec(text)?.[1];
  return id ? { approved: id } : null;
}

function uuid(value: unknown): value is string {
  return isServerOrderUuid(value) && value.length === 36;
}

// The default authority is closed. A scope is selected before a provider action starts.
function dependencies(sandboxOpen: boolean): PayPalChargeDeps {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('WEB_PAYMENT_CHARGE_CONFIGURATION');
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (target, init) => fetch(target, { ...init, cache: 'no-store' }) },
  });
  const authority = payPalSandboxChargeAuthority(sandboxOpen, createRpcChargeBindingSource(client));
  return {
    repository: createWebPaymentChargeRepository(client),
    bindings: authority.bindings,
    entry: createRpcProviderEntryGate(client),
    credentials: authority.credentials,
    transport: createPayPalFetchTransport((target, init) => fetch(target, init)),
    nowMs: Date.now,
    log: ({ level, code, orderId, httpStatus }) => {
      const log = level === 'error' ? logSafeError : logSafeWarn;
      log(code, new Error(code), { orderId, httpStatus });
    },
  };
}

function execute(action: Action, deps: PayPalChargeDeps, input: OrderInput, approved: string): Promise<PayPalChargeOutcome> {
  switch (action) {
    case 'provider-order': return ensurePayPalProviderOrder(deps, input);
    case 'capture': return capturePayPalOrder(deps, { ...input, approvedProviderOrderId: approved });
    case 'reconcile': return reconcilePayPalOrder(deps, input);
    case 'status': return getPayPalChargeStatus(deps, input);
  }
}

export function createPayPalOrderHandler(action: Action) {
  const post = action !== 'status';
  return async (request: NextRequest, context: { params: Promise<{ orderId: string }> }): Promise<Response> => {
    let id: string | undefined;
    try {
      if (!allowedOrigin(request, post)) return respond({ error: 'WEB_PAYMENT_NOT_AVAILABLE' }, 403);
      const { orderId } = await context.params;
      if (!uuid(orderId) || request.nextUrl.search) return respond({ error: 'INVALID_WEB_PAYMENT_ORDER' }, 400);
      id = orderId.toLowerCase();
      const input = post ? await postInput(request, action) : { approved: '' };
      if (!input) return respond({ error: 'INVALID_WEB_PAYMENT_ORDER' }, 400);

      const session = await createSupabaseServerClient();
      const { data, error } = await session.auth.getUser();
      if (error) {
        if (error.status && authRejectionStatuses.has(error.status)) {
          return respond({ error: 'AUTHENTICATION_REQUIRED' }, 401);
        }
        throw new Error('WEB_PAYMENT_CHARGE_AUTH');
      }
      if (!data.user) return respond({ error: 'AUTHENTICATION_REQUIRED' }, 401);
      if (!uuid(data.user.id)) throw new Error('WEB_PAYMENT_CHARGE_AUTH');
      const actorUserId = data.user.id.toLowerCase();
      // The review account reads only the status of its own orders. It never reaches a provider-facing action.
      // Already-submitted orders stay with the internal operator reconciliation, which this route does not change.
      if (action !== 'status' && isReviewAccount(actorUserId)) return respond({ error: 'WEB_PAYMENT_NOT_AVAILABLE' }, 403);
      const sandboxOpen = isPayPalOverseasSandboxOpen(payPalSandboxRequestHost(request.headers, request.nextUrl.host));
      if (action !== 'status' && sandboxOpen && !isPayPalSandboxActor(actorUserId)) {
        return respond({ error: 'WEB_PAYMENT_NOT_AVAILABLE' }, 403);
      }
      let deps = dependencies(sandboxOpen);
      let recoveryOnly = false;
      if (action === 'provider-order' || action === 'capture'
        || (action === 'reconcile' && (sandboxOpen || usesPayPalProductionDatabase()))) {
        // A linked provider order can be returned without making a new DB claim.
        // Check its immutable environment before releasing the ID to the SDK.
        const owned = await deps.repository.getChargeContext(actorUserId, id);
        if (owned.kind === 'NOT_FOUND') return respond(toPayPalChargeBrowserDto(id, { kind: 'NOT_FOUND' }), 404);
        // The dedicated SANDBOX scope serves only PayPal SANDBOX orders. The environment of an order never changes, so a
        // LIVE (or any other) context is refused here, with or without a provider context, before a linked provider
        // order ID is disclosed or a binding read or provider-facing step starts. This applies to administrators too.
        // Status and every path outside the scope keep their policy.
        if (sandboxOpen && (owned.context.provider !== 'PAYPAL' || owned.context.environment !== 'SANDBOX')) {
          return respond({ error: 'WEB_PAYMENT_NOT_AVAILABLE' }, 403);
        }
        if (owned.context.provider === 'PAYPAL' && owned.context.environment === 'LIVE') {
          const scope = readPayPalLiveScope(payPalLiveRequestHost(request.headers, request.nextUrl));
          recoveryOnly = action === 'reconcile' && !scope?.checkout;
          if (!scope || !usesPayPalProductionDatabase() || data.user.is_anonymous === true || actorUserId !== scope.actorUserId
            || (!scope.checkout && (!recoveryOnly || !hasPayPalSubmissionRecovery(owned.context)))) {
            return respond({ error: 'WEB_PAYMENT_NOT_AVAILABLE' }, 403);
          }
          deps = { ...deps, ...payPalLiveChargeAuthority(scope, deps.bindings) };
        } else if (owned.context.environment === 'SANDBOX' && !sandboxOpen && action !== 'reconcile') {
          // Outside the overseas scope SANDBOX stays an administrator trial with the closed resolver.
          const profile = await session.from('user_profiles').select(ADMIN_FLAG_COLUMNS).eq('id', actorUserId).maybeSingle();
          if (profile.error) throw new Error('WEB_PAYMENT_PROFILE_UNAVAILABLE');
          if (!isAdminProfile(profile.data)) return respond({ error: 'WEB_PAYMENT_NOT_AVAILABLE' }, 403);
        } else if (sandboxOpen && owned.context.environment === 'SANDBOX' && owned.context.contextId !== null) {
          // Inside the scope an ordinary owner may continue. A context that already exists must carry the pinned
          // non-KR binding before a linked provider order ID is disclosed or a provider-facing read starts.
          // A new order has no context yet: the orchestrator checks the binding after prepare, before any provider call.
          // The DB entry, claim and allowlist gates still decide.
          let binding;
          try { binding = await deps.bindings.getProviderBinding(actorUserId, id); }
          catch (failure) {
            if (failure instanceof SandboxBindingRefused) return respond({ error: 'WEB_PAYMENT_NOT_AVAILABLE' }, 403);
            throw failure;
          }
          if ('kind' in binding || !matchesPinnedSandboxBinding(binding)) return respond({ error: 'WEB_PAYMENT_NOT_AVAILABLE' }, 403);
        }
      }
      const outcome = await execute(action, deps, { actorUserId, orderId: id, ...(recoveryOnly ? { recoveryOnly } : {}) }, input.approved);
      return respond(toPayPalChargeBrowserDto(id, outcome), outcomeStatuses[outcome.kind]);
    } catch {
      logSafeError('payment.paypal.charge.context.failed', new Error('WEB_PAYMENT_CHARGE_UNAVAILABLE'), { orderId: id });
      return respond(id ? toPayPalChargeBrowserDto(id, { kind: 'UNAVAILABLE', stage: 'CONTEXT' })
        : { error: 'WEB_PAYMENT_ORDER_UNAVAILABLE' }, 503);
    }
  };
}
