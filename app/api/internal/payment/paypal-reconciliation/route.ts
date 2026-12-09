import { createLiveReconciliationDeps, createReconciliationHandler } from '@/lib/payment/paypal-charge/reconciliation-entry';

export const runtime = 'nodejs';
export const maxDuration = 120;

const handler = createReconciliationHandler(createLiveReconciliationDeps());

export async function POST(request: Request): Promise<Response> {
  return handler(request);
}
