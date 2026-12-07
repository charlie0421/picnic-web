'use server';

import { headers } from 'next/headers';
import { isPayPalOverseasStorefrontOpen, payPalSandboxRequestHost } from '@/lib/payment/paypal-charge/sandbox-scope';
import { reviewerSession } from '@/lib/payment/portone-hosted/reviewer';
import { Products } from '@/types/interfaces';
import createClient from '@/utils/supabase-server-client';
import { StarCandyProductsPresenter } from '@/components/client/star-candy/StarCandyProductsPresenter';

interface StarCandyProductsFetcherProps {
  className?: string;
}

// Fixed text for a catalog client that cannot be constructed (for example, no SUPABASE_URL). The raw error can name
// configuration, so it is never shown.
const CATALOG_UNAVAILABLE = '상품 정보를 불러올 수 없습니다. 잠시 후 다시 시도해 주세요.';

export default async function StarCandyProductsFetcherServer({ className }: StarCandyProductsFetcherProps) {
  let products: Products[] = [];
  let error: string | null = null;
  // The shared catalog client reads SUPABASE_URL directly and does not fall back. A construction failure shows the
  // unavailable state here instead of failing the whole page.
  let supabase: Awaited<ReturnType<typeof createClient>> | null = null;
  try {
    supabase = await createClient();
  } catch {
    error = CATALOG_UNAVAILABLE;
  }

  if (supabase) {
    try {
      const { data, error: fetchError } = await supabase
        .from('products')
        .select('*')
        .eq('product_type', 'consumable')
        .not('star_candy', 'is', null)
        .or('web_price_krw.not.is.null,web_price_usd.not.is.null')
        .order('web_display_order', { ascending: true, nullsFirst: false })
        .order('star_candy', { ascending: true })
        .limit(20);

      if (fetchError) throw fetchError;
      if (!data) {
        products = [];
      } else {
        // 이미 쿼리에서 필터링했지만 추가 안전장치
        products = data.filter(
          (product) => product.web_price_krw || product.web_price_usd
        );
      }

      if (products.length === 0) {
        error = '웹 가격 정보가 설정되지 않았습니다. 관리자에게 문의하세요.';
      }
    } catch (err) {
      if (err instanceof Error) {
        error = err.message;
      } else {
        error = 'Unknown error occurred';
      }
    }
  }

  // A reviewer lookup failure closes the review window without disabling the normal storefront.
  const reviewer = await reviewerSession().catch(() => null);
  // Server-only overseas PayPal SANDBOX scope for this exact host, with the pinned public SDK app. It opens only the
  // UI; every route checks again. An ambiguous host keeps it closed.
  const payPalOverseasSandbox = await headers()
    .then(list => isPayPalOverseasStorefrontOpen(payPalSandboxRequestHost(list)))
    .catch(() => false);
  return (
    <StarCandyProductsPresenter
      reviewerId={reviewer?.id}
      payPalOverseasSandbox={payPalOverseasSandbox}
      products={products}
      error={error}
      className={className}
    />
  );
} 