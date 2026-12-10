import { withSafeErrors } from '@/utils/with-safe-errors';
import { NextRequest, NextResponse } from 'next/server';
import { logSafeError } from '@/utils/log-safe-error';
import { createServerSupabaseClient, isWithdrawnUser } from '@/lib/supabase/server';
import { requireAgreementForUser } from '@/lib/required-agreement/server';

const PAYPAL_API_URL = process.env.PAYPAL_ENV === 'production'
  ? 'https://api-m.paypal.com'
  : 'https://api-m.sandbox.paypal.com';

const PAYPAL_CLIENT_ID = process.env.PAYPAL_CLIENT_ID || '';
const PAYPAL_CLIENT_SECRET = process.env.PAYPAL_CLIENT_SECRET || '';

interface CreateOrderRequest {
  productId: string;
}

// Get PayPal access token
async function getPayPalAccessToken(): Promise<string> {
  const auth = Buffer.from(`${PAYPAL_CLIENT_ID}:${PAYPAL_CLIENT_SECRET}`).toString('base64');

  const response = await fetch(`${PAYPAL_API_URL}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error('Failed to get PayPal access token');
  }

  return data.access_token;
}

export const POST = withSafeErrors('payment.paypal.create_order.post.unhandled', async function POST(request: NextRequest) {
  try {
    const supabase = await createServerSupabaseClient();

    // Get current user
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    // 탈퇴 계정 차단 — 민감 작업이라 조회 오류 시에도 차단(fail-closed)
    if (await isWithdrawnUser(user.id, { failClosed: true })) {
      return NextResponse.json({ error: 'A member who has unsubscribed.' }, { status: 403 });
    }

    // 필수 약관 동의 전에는 결제를 시작하지 않는다(PICNIC-3353, D6). 상품 조회·PayPal 호출 전.
    const agreementDenied = await requireAgreementForUser(supabase, user.id);
    if (agreementDenied) return agreementDenied;

    const body: CreateOrderRequest = await request.json();
    const { productId } = body;

    if (!productId) {
      return NextResponse.json(
        { error: 'Invalid request data' },
        { status: 400 }
      );
    }

    // Server-authoritative product lookup — never trust client-provided price/quantity
    const { data: product, error: productError } = await supabase
      .from('products')
      .select('id, product_name, web_price_usd, star_candy, web_bonus_amount')
      .eq('id', productId)
      .maybeSingle();

    if (productError) {
      logSafeError('payment.paypal.create.product.failed', productError, { userId: user.id, productId, errorCode: productError.code });
      return NextResponse.json(
        { error: 'Invalid request data' },
        { status: 400 }
      );
    }

    if (!product || product.web_price_usd == null) {
      return NextResponse.json(
        { error: 'Invalid request data' },
        { status: 400 }
      );
    }

    const priceValue = product.web_price_usd.toFixed(2);

    // PayPal v2 caps `custom_id` at 127 characters and silently truncates
    // anything longer. Truncation here would corrupt the JSON we read back at
    // capture time and cause every subsequent capture to fail JSON.parse —
    // failing closed early is much easier to diagnose than the silent capture-
    // side regression. We abort instead of hashing because the only inputs are
    // a UUID + product id; if this guard ever trips, the upstream id format
    // changed and we want to know.
    const customIdPayload = JSON.stringify({
      productId: product.id,
      userId: user.id,
    });
    if (customIdPayload.length > 127) {
      logSafeError('payment.paypal.create.metadata.failed', undefined, { userId: user.id, productId: product.id });
      return NextResponse.json(
        { error: 'Invalid request data' },
        { status: 400 }
      );
    }

    // Get PayPal access token
    const accessToken = await getPayPalAccessToken();

    // Create PayPal order
    const orderData = {
      intent: 'CAPTURE',
      purchase_units: [{
        reference_id: product.id,
        description: `${product.product_name ?? 'Star Candy'} - ${product.star_candy ?? 0} Star Candy`,
        amount: {
          currency_code: 'USD',
          value: priceValue,
        },
        custom_id: customIdPayload,
      }],
      application_context: {
        brand_name: 'Picnic',
        landing_page: 'LOGIN',
        user_action: 'PAY_NOW',
        return_url: `${process.env.NEXT_PUBLIC_APP_URL}/payment/success`,
        cancel_url: `${process.env.NEXT_PUBLIC_APP_URL}/star-candy`,
      },
    };

    const response = await fetch(`${PAYPAL_API_URL}/v2/checkout/orders`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'PayPal-Request-Id': `${product.id}-${Date.now()}`,
      },
      body: JSON.stringify(orderData),
    });

    const order = await response.json();

    if (!response.ok) {
      logSafeError('payment.paypal.create.provider.failed', undefined, { userId: user.id, productId: product.id, httpStatus: response.status });
      return NextResponse.json(
        { error: 'Failed to create PayPal order' },
        { status: 500 }
      );
    }

    return NextResponse.json({ orderID: order.id });

  } catch (error) {
    logSafeError('payment.paypal.create.failed', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
});
