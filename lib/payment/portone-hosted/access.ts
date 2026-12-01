import 'server-only';
import type { createSupabaseServerClient } from '@/lib/supabase/server';
import { PORTONE_HOSTED_CHECKOUT_ENABLED } from '../availability';

type Session = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export async function canStartPortOnePayment(session: Session, actorUserId: string): Promise<boolean> {
  if (!PORTONE_HOSTED_CHECKOUT_ENABLED) return false;

  const profile = await session.from('user_profiles')
    .select('is_admin')
    .eq('id', actorUserId)
    .is('deleted_at', null)
    .maybeSingle();
  if (profile.error) throw new Error('PORTONE_HOSTED_PROFILE_UNAVAILABLE');
  return profile.data?.is_admin === true;
}
