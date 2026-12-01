import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ replace: vi.fn(), params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace }), useSearchParams: () => mocks.params }));
vi.mock('@/utils/auth-redirect', () => ({ handlePostLoginRedirect: (path?: string) => path ?? '/ko/vote' }));

import { useAuthRedirect } from '@/hooks/auth/useAuthRedirect';

beforeEach(() => { mocks.replace.mockClear(); });

describe('useAuthRedirect', () => {
  it.each([['', '/ko/vote'], ['returnTo=%2Fko%2Fmypage', '/ko/mypage'], ['error=', '/ko/vote'], ['error=&returnTo=%2Fko%2Fmypage', '/ko/mypage'], ['error=auth_exchange_failed', null], ['error=server_error&returnTo=%2Fko%2Fmypage', null]])('a logged-in visitor at the login page with "%s" goes to %s', (query, target) => {
    mocks.params = new URLSearchParams(query);
    renderHook(() => useAuthRedirect(true, true, false));
    expect(mocks.replace.mock.calls).toEqual(target ? [[target]] : []);
  });

  it('nobody else is moved', () => {
    mocks.params = new URLSearchParams();
    renderHook(() => useAuthRedirect(true, false, false));
    renderHook(() => useAuthRedirect(false, true, false));
    renderHook(() => useAuthRedirect(true, true, true));
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
