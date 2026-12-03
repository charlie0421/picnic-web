import 'server-only';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { PORTONE_HOSTED_CHECKOUT_ENABLED } from '../availability';
import { isReviewAccount } from './access';

export function reviewLoginEmail() {
  if (!process.env.PORTONE_REVIEWER_USER_ID || !process.env.PORTONE_REVIEW_TEST_CHANNEL_KEY) return null;
  return process.env.PORTONE_REVIEW_LOGIN_EMAIL?.trim().toLowerCase() || null;
}

export async function hasActiveReviewerProfile(session: Awaited<ReturnType<typeof createSupabaseServerClient>>, userId: string) {
  if (!isReviewAccount(userId)) return false;
  const profile = await session.from('user_profiles').select('is_admin,is_super_admin')
    .eq('id', userId).is('deleted_at', null).maybeSingle();
  return !profile.error && profile.data?.is_admin === false && profile.data.is_super_admin === false;
}

export async function reviewerSession() {
  if (!PORTONE_HOSTED_CHECKOUT_ENABLED || !process.env.PORTONE_REVIEWER_USER_ID || !process.env.PORTONE_REVIEW_TEST_CHANNEL_KEY) return null;
  const session = await createSupabaseServerClient();
  const { data: { user }, error } = await session.auth.getUser();
  if (error || !user || !await hasActiveReviewerProfile(session, user.id)) return null;
  return { id: user.id, session };
}
