import { createPayPalOrderHandler } from '@/lib/payment/paypal-charge/order-entry';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 180;
export const POST = createPayPalOrderHandler('provider-order');
