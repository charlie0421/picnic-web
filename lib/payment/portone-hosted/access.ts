import 'server-only';
import { ADMIN_FLAG_COLUMNS, isAdminProfile } from '@/lib/auth/is-admin';
import type { createSupabaseServerClient } from '@/lib/supabase/server';
import { PORTONE_HOSTED_CHECKOUT_ENABLED, PORTONE_HOSTED_CUSTOMER_CHECKOUT_ENABLED } from '../availability';

type Session = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export async function canStartPortOnePayment(session: Session, actorUserId: string): Promise<boolean> {
  if (!PORTONE_HOSTED_CHECKOUT_ENABLED) return false;
  if (PORTONE_HOSTED_CUSTOMER_CHECKOUT_ENABLED) return true;

  const profile = await session.from('user_profiles')
    .select(ADMIN_FLAG_COLUMNS)
    .eq('id', actorUserId)
    .is('deleted_at', null)
    .maybeSingle();
  if (profile.error) throw new Error('PORTONE_HOSTED_PROFILE_UNAVAILABLE');
  return isAdminProfile(profile.data);
}
