import { withSafeErrors } from '@/utils/with-safe-errors';
import { NextResponse } from 'next/server';

export const POST = withSafeErrors('auth.register.post.unhandled', async function POST(_request: Request) {
  return NextResponse.json({ error: 'EMAIL_SIGNUP_DISABLED' }, {
    status: 403, headers: { 'Cache-Control': 'no-store' },
  });
});
