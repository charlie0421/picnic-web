import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ replace: vi.fn(), dialog: vi.fn(async () => {}), ready: false, params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace }), useSearchParams: () => mocks.params }));
vi.mock('@/components/ui/Dialog/DialogProvider', () => ({ useWithdrawnUserDialog: () => mocks.dialog }));
vi.mock('@/hooks/useTranslationReady', () => ({ useTranslationReady: () => mocks.ready }));
vi.mock('@/stores/languageStore', () => ({ useLanguageStore: () => ({ t: (key: string) => (mocks.ready ? `[${key}]` : ''), currentLanguage: 'ja' }) }));

import { useOAuthError } from '@/hooks/auth/useOAuthError';

beforeEach(() => {
  mocks.replace.mockClear();
  mocks.dialog.mockClear();
  mocks.ready = true;
  localStorage.clear();
});

describe('useOAuthError', () => {
  it.each([
    ['error=auth_exchange_failed', 'exchange_failed'],
    ['error=auth_code_missing', 'exchange_failed'],
    ['error=auth_check_failed', 'check_failed'],
    ['error=server_error&error_description=Secret', 'exchange_failed'],
    ['error=access_denied', 'cancelled'],
    ['error=access_denied&error_code=user_banned', 'exchange_failed'],
  ])('an error that still arrives at the login page (%s) goes to the error screen', (query, reason) => {
    mocks.params = new URLSearchParams(query);
    renderHook(() => useOAuthError(true));
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledWith(`/ja/login/error?reason=${reason}`);
    expect(mocks.dialog).not.toHaveBeenCalled();
  });

  it('a state mismatch also forgets where the login started', () => {
    localStorage.setItem('auth_return_url', '/ja/vote');
    mocks.params = new URLSearchParams('error=bad_oauth_state');
    renderHook(() => useOAuthError(true));
    expect(localStorage.getItem('auth_return_url')).toBeNull();
    expect(mocks.replace).toHaveBeenCalledWith('/ja/login/error?reason=exchange_failed');
  });

  it('waits until the language is known', () => {
    mocks.ready = false;
    mocks.params = new URLSearchParams('error=auth_exchange_failed');
    const { rerender } = renderHook(() => useOAuthError(true));
    expect(mocks.replace).not.toHaveBeenCalled();
    act(() => { mocks.ready = true; });
    rerender();
    expect(mocks.replace).toHaveBeenCalledWith('/ja/login/error?reason=exchange_failed');
  });

  it('shows the withdrawn dialog with its text', () => {
    mocks.params = new URLSearchParams('error=withdrawn');
    renderHook(() => useOAuthError(true));
    expect(mocks.dialog).toHaveBeenCalledWith({ title: '[error_message_withdrawal]', description: '[error_message_withdrawal]' });
    expect(mocks.replace.mock.calls.flat().join()).not.toContain('/login/error');
  });

  it.each(['', 'error='])('does nothing without an error (%j)', (query) => {
    mocks.params = new URLSearchParams(query);
    renderHook(() => useOAuthError(true));
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
