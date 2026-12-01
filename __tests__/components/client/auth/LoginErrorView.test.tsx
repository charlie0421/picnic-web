// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  vi.useRealTimers();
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

  it('keeps a login that another tab completed after this screen was opened', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    open('reason=exchange_failed');
    mocks.token = 'new-login';
    await act(async () => { fireEvent.click(screen.getByText('[login_failed_reset_button]')); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.order).toEqual([]);
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it.each([['expired before', null, 'expired'], ['was there when the screen was opened', 'broken', 'broken']])('clears a login that %s', async (_label, before, now) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    mocks.token = before;
    open('reason=exchange_failed');
    mocks.token = now;
    await act(async () => { fireEvent.click(screen.getByText('[login_failed_reset_button]')); });
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(mocks.order).toEqual(['cleared', 'open /ja/login']);
  });

  it('offers nothing else while the login is being cleared', async () => {
    let answer: (response: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
    open();
    await act(async () => { fireEvent.click(screen.getByText('[login_failed_reset_button]')); });
    expect(screen.queryByText('[login_failed_retry]')).toBeNull();
    expect(screen.queryByText('[login_home_button]')).toBeNull();
    await act(async () => { answer(new Response('{}', { status: 200 })); });
    expect(mocks.order).toEqual(['cleared', 'open /ja/login']);
  });

  it('does not move a visitor who has left the screen', async () => {
    let answer: (response: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
    const { unmount } = open();
    await act(async () => { fireEvent.click(screen.getByText('[login_failed_reset_button]')); });
    unmount();
    await act(async () => { answer(new Response('{}', { status: 200 })); });
    expect(mocks.order).toEqual(['cleared']);
  });

  it('clears the login on the server, then in the browser, then opens the login page', async () => {
    const fetchMock = vi.fn(async () => { mocks.order.push('server'); return new Response('{}', { status: 200 }); });
    vi.stubGlobal('fetch', fetchMock);
    open('reason=exchange_failed');
    await act(async () => { fireEvent.click(screen.getByText('[login_failed_reset_button]')); });
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/logout', expect.objectContaining({ method: 'POST', credentials: 'same-origin' }));
    expect(mocks.order).toEqual(['server', 'cleared', 'open /ja/login']);
  });

  it.each([['fails', async () => { throw new TypeError('offline'); }], ['answers with an error', async () => new Response('{}', { status: 500 })]])('clears the browser even when the server %s', async (_label, answer) => {
    vi.stubGlobal('fetch', vi.fn(answer));
    open();
    await act(async () => { fireEvent.click(screen.getByText('[login_failed_reset_button]')); });
    expect(mocks.order).toEqual(['cleared', 'open /ja/login']);
  });

  it('does not wait for a server that never answers, and cannot be pressed twice', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string, { signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    vi.stubGlobal('fetch', fetchMock);
    open();
    await act(async () => { fireEvent.click(screen.getByText('[login_failed_reset_button]')); });
    const pressed = screen.getByText('[login_failed_resetting]') as HTMLButtonElement;
    expect(pressed.disabled).toBe(true);
    fireEvent.click(pressed);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.order).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(mocks.order).toEqual(['cleared', 'open /ja/login']);
  });
});
