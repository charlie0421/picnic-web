import { createServerClient } from '@supabase/ssr';
import { NextRequest, NextResponse } from 'next/server';
import { hasActiveReviewerProfile, reviewLoginEmail } from '@/lib/payment/portone-hosted/reviewer';
import { createSessionCookieStore } from '@/lib/supabase/session-cookies';
import type { Database } from '@/types/supabase';
import { withSafeErrors } from '@/utils/with-safe-errors';

const headers = { 'Cache-Control': 'no-store' };

export const POST = withSafeErrors('auth.review_login.post.unhandled', async function POST(request: NextRequest) {
  const allowedEmail = reviewLoginEmail();
  if (!allowedEmail) return new NextResponse(null, { status: 404, headers });
  if (request.headers.get('origin') !== request.nextUrl.origin) {
    return new NextResponse(null, { status: 403, headers });
  }
  const redirect = (path: string) => NextResponse.redirect(new URL(path, request.url), { status: 303, headers });
  const denied = () => redirect('/ko/review-login?error=1');
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return denied();
  const form = await request.formData();
  const email = form.get('email');
  const password = form.get('password');
  if (typeof email !== 'string' || email.trim().toLowerCase() !== allowedEmail ||
      typeof password !== 'string' || !password || password.length > 256) return denied();

  const staged = createSessionCookieStore(request.headers.get('cookie'), request.nextUrl.host, {
    hideSession: true, secure: request.nextUrl.protocol === 'https:',
  });
  staged.keepVerifiers();
  const session = createServerClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: staged.cookies,
  });
  const { data, error } = await session.auth.signInWithPassword({ email: allowedEmail, password });
  if (error || !data.user || data.session?.user.id !== data.user.id ||
      !await hasActiveReviewerProfile(session, data.user.id)) return denied();
  const response = redirect('/ko/star-candy');
  staged.applyTo(response, { path: '/', sameSite: 'lax' });
  return response;
});
