'use server';

import { randomUUID } from 'node:crypto';
import { readPortOneHostedChannels } from './config';
import { reviewerSession } from './reviewer';
import { createPortOneHostedDependencies } from './runtime';

// Next server action. Authenticate on every opening. There is deliberately no writable order or confirmation token.
export async function openReviewWindow(productId: string, displayedAmount: number) {
  if (typeof productId !== 'string' || !/^[A-Z0-9_]{1,10}$/.test(productId)
    || !Number.isSafeInteger(displayedAmount) || displayedAmount <= 0) return null;
  const reviewer = await reviewerSession();
  if (!reviewer) return null;
  const channel = readPortOneHostedChannels().reviewCard(process.env.PORTONE_REVIEW_TEST_CHANNEL_KEY ?? '');
  if (!channel || !await createPortOneHostedDependencies().availability?.isOpen('TEST')) return null;
  const now = new Date().toISOString();
  const { data, error } = await reviewer.session.from('products').select('product_name,web_price_krw')
    .eq('id', productId).eq('product_type', 'consumable').gt('star_candy', 0)
    .or(`start_at.is.null,start_at.lte.${now}`).or(`end_at.is.null,end_at.gt.${now}`).maybeSingle();
  if (error || data?.web_price_krw !== displayedAmount || typeof data.product_name !== 'string' || !data.product_name.trim()) return null;
  return { storeId: channel.store_id, channelKey: channel.channelKey, paymentId: 'web_r_' + randomUUID().replaceAll('-', ''),
    totalAmount: displayedAmount, orderName: data.product_name };
}
