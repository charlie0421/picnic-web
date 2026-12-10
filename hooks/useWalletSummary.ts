import useSWR from 'swr';
import { useAuth } from '@/lib/supabase/auth-provider';
import type { WalletSummary } from '@/types/wallet';
import {
  isRequiredAgreementResponse,
  redirectToRequiredAgreement,
} from '@/lib/required-agreement/handle-required-agreement';

export const WALLET_SUMMARY_KEY = '/api/user/wallet';

// 동의 전 회원(PICNIC-3353)은 403 REQUIRED_AGREEMENT 다. 본문이 success:false 라 잔액은 비고,
// 화면은 동의 화면으로 간다. 던지지 않는다(SWR 재시도로 같은 거절을 반복하지 않게).
export async function walletSummaryFetcher(url: string) {
  const res = await fetch(url);
  const body = await res.json();
  if (isRequiredAgreementResponse(res.status, body)) redirectToRequiredAgreement();
  return body;
}

export function useWalletSummary() {
  const { user } = useAuth();

  const { data, error, isLoading, mutate } = useSWR(
    user ? WALLET_SUMMARY_KEY : null,
    walletSummaryFetcher,
  );

  const wallet: WalletSummary | null = data?.success ? data.wallet : null;

  return { wallet, isLoading, error, mutate };
}
