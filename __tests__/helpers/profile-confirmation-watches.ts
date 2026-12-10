/**
 * 확인 기록(D12)의 감시가 몇 개 남았는지 센다. 요청이 끝나거나 중단된 뒤 감시가 남지 않는지(m1) 보려고 쓴다.
 *
 * vi.mock('@/lib/supabase/auth-store-profile-confirmation', async (importOriginal) =>
 *   (await import('../helpers/profile-confirmation-watches')).withWatchCounting(await importOriginal()));
 */
type ConfirmationModule = typeof import('@/lib/supabase/auth-store-profile-confirmation');

export const activeWatches = { count: 0 };

export function withWatchCounting(actual: ConfirmationModule): ConfirmationModule {
  return {
    ...actual,
    watchProfileConfirmation: (userId: string, onLost: () => void) => {
      let live = true;
      activeWatches.count += 1;
      const end = () => {
        if (!live) return;
        live = false;
        activeWatches.count -= 1;
      };
      const stop = actual.watchProfileConfirmation(userId, () => {
        end();
        onLost();
      });
      return () => {
        end();
        stop();
      };
    },
  };
}
