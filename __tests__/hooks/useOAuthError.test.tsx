import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ replace: vi.fn(), dialog: vi.fn(async () => {}), ready: false, params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace }), useSearchParams: () => mocks.params }));
vi.mock('@/components/ui/Dialog/DialogProvider', () => ({ useWithdrawnUserDialog: () => mocks.dialog }));
vi.mock('@/hooks/useTranslationReady', () => ({ useTranslationReady: () => mocks.ready }));
vi.mock('@/stores/languageStore', () => ({ useLanguageStore: () => ({ t: (key: string) => (mocks.ready ? `[${key}]` : '') }) }));

import { useOAuthError } from '@/hooks/auth/useOAuthError';

const setError = vi.fn();
beforeEach(() => {
  mocks.replace.mockClear();
  mocks.dialog.mockClear();
  setError.mockClear();
  mocks.ready = false;
});

describe('useOAuthError', () => {
  it('keeps the error in the address until the message can be shown', () => {
    mocks.params = new URLSearchParams('error=auth_exchange_failed');
    window.history.replaceState(null, '', '/ko/login?error=auth_exchange_failed&returnTo=%2Fvote');
    const { rerender } = renderHook(() => useOAuthError(true, setError));
    expect(setError).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
    act(() => { mocks.ready = true; });
    rerender();
    expect(setError).toHaveBeenCalledWith('[login_error_oauth_issue]');
    // 주소만 고친다. router.replace 는 페이지를 다시 만들어 문구를 지운다.
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(window.location.search).toBe('?returnTo=%2Fvote');
  });

  it('shows the withdrawn dialog with its text', () => {
    mocks.params = new URLSearchParams('error=withdrawn');
    mocks.ready = true;
    renderHook(() => useOAuthError(true, setError));
    expect(mocks.dialog).toHaveBeenCalledWith({ title: '[error_message_withdrawal]', description: '[error_message_withdrawal]' });
  });

  it('keeps the earlier messages', () => {
    mocks.ready = true;
    mocks.params = new URLSearchParams('error=bad_oauth_state');
    renderHook(() => useOAuthError(true, setError));
    expect(setError).toHaveBeenLastCalledWith('[login_error_security_cancel]');
    mocks.params = new URLSearchParams('error=auth_code_missing');
    renderHook(() => useOAuthError(true, setError));
    expect(setError).toHaveBeenLastCalledWith('[login_error_auth]: auth_code_missing');
  });

  it('does nothing without an error', () => {
    mocks.ready = true;
    mocks.params = new URLSearchParams();
    renderHook(() => useOAuthError(true, setError));
    expect(setError).not.toHaveBeenCalled();
  });
});
