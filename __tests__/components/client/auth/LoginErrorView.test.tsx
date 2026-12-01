// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ params: new URLSearchParams(), ready: true, authenticated: false, initialized: true, loading: false, token: null as string | null, clear: vi.fn(), assign: vi.fn(), reload: vi.fn(), order: [] as string[] }));

vi.mock('next/navigation', () => ({ useSearchParams: () => mocks.params }));
vi.mock('next/link', () => ({ default: ({ href, children, prefetch: _prefetch, ...props }: { href: string; children: React.ReactNode; prefetch?: boolean }) => <a href={href} {...props}>{children}</a> }));
vi.mock('@/components/layouts/LanguageSelector', () => ({ default: () => <div data-testid='languages' /> }));
vi.mock('@/hooks/useTranslationReady', () => ({ useTranslationReady: () => mocks.ready }));
vi.mock('@/stores/languageStore', () => ({ useLanguageStore: () => ({ t: (key: string) => `[${key}]`, currentLanguage: 'ja' }) }));
vi.mock('@/lib/supabase/auth-provider', () => ({ useAuth: () => ({ isAuthenticated: mocks.authenticated, isInitialized: mocks.initialized, isLoading: mocks.loading }) }));
vi.mock('@/utils/jwt-parser-source', () => ({ getSupabaseTokenFromCookies: () => mocks.token }));
vi.mock('@/utils/jwt-parser-core', () => ({ extractUserFromJWT: (token: string) => (token === 'expired' ? null : { id: 'user' }) }));
vi.mock('@/lib/supabase/storage-cleanup', () => ({ clearBrowserAuthState: mocks.clear }));

import { LoginErrorView } from '@/components/client/auth/login/LoginErrorView';

const open = (query = '') => {
  mocks.params = new URLSearchParams(query);
  return render(<LoginErrorView />);
};

beforeEach(() => {
  mocks.ready = true;
  mocks.authenticated = false;
  mocks.initialized = true;
  mocks.loading = false;
  mocks.token = null;
  mocks.order.length = 0;
  mocks.reload.mockReset();
  mocks.clear.mockReset().mockImplementation(() => { mocks.order.push('cleared'); });
  mocks.assign.mockReset().mockImplementation((url: string) => { mocks.order.push(`open ${url}`); });
  vi.stubGlobal('location', { assign: mocks.assign, reload: mocks.reload });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('login error screen', () => {
  it.each([
    ['', 'login_failed_title', 'login_failed_exchange', 'exchange_failed'],
    ['reason=exchange_failed', 'login_failed_title', 'login_failed_exchange', 'exchange_failed'],
    ['reason=cancelled', 'login_failed_cancelled_title', 'login_failed_cancelled', 'cancelled'],
    ['reason=check_failed', 'login_failed_title', 'login_failed_check', 'check_failed'],
    ['reason=%3Cb%3Ex&error=Secret&error_description=Secret', 'login_failed_title', 'login_failed_exchange', 'exchange_failed'],
  ])('explains %s', (query, title, body, code) => {
    const { container } = open(query);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(`[${title}]`);
    expect(screen.getByRole('alert').textContent).toContain(`[${body}]`);
    expect(container.textContent).toContain(`[login_failed_code]: ${code}`);
    expect(container.textContent).not.toContain('Secret');
    expect(container.innerHTML).not.toContain('<b>');
  });

  it('offers the login and the home page in the language of the visitor', () => {
    open('reason=exchange_failed');
    expect(screen.getByText('[login_failed_retry]').getAttribute('href')).toBe('/ja/login');
    expect(screen.getByText('[login_home_button]').getAttribute('href')).toBe('/ja');
  });

  it('shows no empty text before the translations are there', () => {
    mocks.ready = false;
    open('reason=cancelled');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('[login_loading_text]')).toBeTruthy();
  });

  it('tells a visitor who is logged in already, and clears nothing of theirs', () => {
    mocks.authenticated = true;
    open('reason=exchange_failed');
    expect(screen.getByRole('alert').textContent).toContain('[login_failed_signed_in]');
    expect(screen.queryByText('[login_failed_retry]')).toBeNull();
    expect(screen.queryByText('[login_failed_reset_button]')).toBeNull();
    expect(screen.getByText('[login_home_button]')).toBeTruthy();
  });

  it.each([['not initialized', { initialized: false }], ['loading', { loading: true }]])('offers no reset while the login state is %s', (_label, state) => {
    Object.assign(mocks, state);
    open('reason=exchange_failed');
    expect(screen.queryByText('[login_failed_reset_button]')).toBeNull();
    expect(screen.getByText('[login_home_button]')).toBeTruthy();
  });

  it('keeps a login that another tab completed after this screen was opened', () => {
    open('reason=exchange_failed');
    mocks.token = 'new-login';
    fireEvent.click(screen.getByText('[login_failed_reset_button]'));
    expect(mocks.order).toEqual([]);
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it.each([['expired before', null, 'expired'], ['was there when the screen was opened', 'broken', 'broken']])('clears a login that %s', (_label, before, now) => {
    mocks.token = before;
    open('reason=exchange_failed');
    mocks.token = now;
    fireEvent.click(screen.getByText('[login_failed_reset_button]'));
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(mocks.order).toEqual(['cleared', 'open /ja/login']);
  });

  it('clears this browser in one step, without a request that could end after a login in another tab', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    open('reason=exchange_failed');
    fireEvent.click(screen.getByText('[login_failed_reset_button]')); // 기다림 없이 끝난다
    expect(mocks.order).toEqual(['cleared', 'open /ja/login']);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
