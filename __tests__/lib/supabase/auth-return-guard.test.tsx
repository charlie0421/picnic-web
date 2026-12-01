// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('@/lib/supabase/auth-store', () => ({
  AuthStore: {
    getInstance: () => ({
      getState: () => ({ isAuthenticated: true, isInitialized: true, isLoading: false }),
      waitForInitialization: async () => {},
      subscribe: (listener: (state: unknown) => void) => { listener({ isAuthenticated: true, isInitialized: true, isLoading: false }); return () => {}; },
    }),
  },
}));

import { AuthProvider } from '@/lib/supabase/auth-provider';

beforeEach(() => {
  mocks.replace.mockReset();
  localStorage.clear();
  localStorage.setItem('auth_return_url', '/ko/mypage');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the return guard after a login', () => {
  it.each([
    ['/ko/login', true], ['/ko/login/', true], ['/login', true], ['/auth/loading', true], ['/ko', true],
    ['/ko/login?returnTo=%2Fko%2Fmypage', true], ['/ko/login?error=', true], ['/ko/login?error=auth_exchange_failed', false], ['/login?error=server_error&returnTo=%2Fko%2Fmypage', false],
    ['/ko/login/error', false], ['/login/error', false], ['/ko/vote', false],
  ])('%s: moves %s', (address, moves) => {
    const { pathname, search } = new URL(address, 'https://www.picnic.fan');
    vi.stubGlobal('location', { pathname, search, hostname: 'www.picnic.fan', origin: 'https://www.picnic.fan', href: `https://www.picnic.fan${address}`, replace: mocks.replace });
    render(<AuthProvider><p /></AuthProvider>);
    expect(mocks.replace.mock.calls.length > 0).toBe(moves);
    expect(localStorage.getItem('auth_return_url') === null).toBe(moves);
  });
});
