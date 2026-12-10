import type { NextRequest } from 'next/server';
import { canStartPayPalLiveCheckout, payPalLiveRequestHost, readPayPalLiveScope } from '@/lib/payment/paypal-charge/live-scope';
import { allowedOrigin, readJsonText, respond } from '@/lib/payment/paypal-charge/request';
import { isServerOrderUuid, parseServerOrderRequest } from '@/lib/payment/server-order';
import { createPayPalLiveOrder, ServerOrderError } from '@/lib/payment/server-order-repository';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { logSafeError, logSafeWarn } from '@/utils/log-safe-error';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest): Promise<Response> {
  try {
    if (!allowedOrigin(request, true)) return respond({ error: 'WEB_PAYMENT_NOT_AVAILABLE' }, 403);
    const scope = readPayPalLiveScope(payPalLiveRequestHost(request.headers, request.nextUrl));
    if (!scope?.checkout) return respond({ error: 'WEB_PAYMENT_NOT_AVAILABLE' }, 403);
    const text = await readJsonText(request);
    let body: unknown;
    try { body = text === null ? null : JSON.parse(text); } catch { body = null; }
    const input = parseServerOrderRequest(body);
    if (!input || input.provider !== 'paypal' || request.nextUrl.search) {
      return respond({ error: 'INVALID_WEB_PAYMENT_ORDER' }, 400);
    }

    const session = await createSupabaseServerClient();
    const { data: { user }, error } = await session.auth.getUser();
    if (error && error.status !== 400 && error.status !== 401 && error.status !== 403) throw new ServerOrderError('AUTH');
    if (error || !user) return respond({ error: 'AUTHENTICATION_REQUIRED' }, 401);
    if (!isServerOrderUuid(user.id) || user.id.length !== 36) throw new ServerOrderError('AUTH');
    if (input.billingCountry === 'KR' || !await canStartPayPalLiveCheckout(scope, session, user)) {
      return respond({ error: 'WEB_PAYMENT_NOT_AVAILABLE' }, 403);
    }
    if (input.acceptedPolicyVersion !== scope.checkout.policyVersion) {
      return respond({ error: 'WEB_PAYMENT_POLICY_CHANGED' }, 409);
    }
    return respond(await createPayPalLiveOrder({ ...input, actorUserId: scope.actorUserId }, scope.binding.bindingHash));
  } catch (error) {
    const known = error instanceof ServerOrderError ? error : null;
    const code = known?.code ?? 'WEB_PAYMENT_ORDER_UNAVAILABLE';
    const status = known?.status ?? 503;
    if (status >= 500) {
      if (known?.eventCode === 'payment.order.business.unavailable') {
        logSafeWarn(known.eventCode, new Error(code));
      } else {
        logSafeError(known?.eventCode ?? 'payment.order.failed', new Error(code));
      }
    }
    return respond({ error: code }, status);
  }
}
