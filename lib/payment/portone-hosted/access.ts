import 'server-only';
import type { createSupabaseServerClient } from '@/lib/supabase/server';
import { PORTONE_HOSTED_CHECKOUT_ENABLED } from '../availability';

type Session = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export function isReviewAccount(actorUserId: string): boolean {
  const reviewer = process.env.PORTONE_REVIEWER_USER_ID;
  return Boolean(reviewer && reviewer === actorUserId);
}

export async function canStartPortOnePayment(session: Session, actorUserId: string): Promise<boolean> {
  if (!PORTONE_HOSTED_CHECKOUT_ENABLED || isReviewAccount(actorUserId)) return false;

  const profile = await session.from('user_profiles')
    .select('is_admin')
    .eq('id', actorUserId)
    .is('deleted_at', null)
    .maybeSingle();
  if (profile.error) throw new Error('PORTONE_HOSTED_PROFILE_UNAVAILABLE');
  return profile.data?.is_admin === true;
}
