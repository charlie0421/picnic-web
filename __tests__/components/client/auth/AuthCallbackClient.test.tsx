// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ replace: vi.fn(), params: new URLSearchParams(), exchange: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace }), useSearchParams: () => mocks.params }));
vi.mock('@/lib/supabase/client', () => ({ createBrowserSupabaseClient: () => ({ auth: { exchangeCodeForSession: mocks.exchange } }) }));

import AuthCallbackClient from '@/components/client/auth/AuthCallback/AuthCallbackClient';

beforeEach(() => {
  mocks.replace.mockReset();
  vi.stubGlobal('alert', vi.fn());
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['there is no code', ''],
  ['neither the browser nor the server can exchange the code', 'code=c'],
])('opens the login error screen without a dialog when %s', async (_label, query) => {
  mocks.params = new URLSearchParams(query);
  mocks.exchange.mockResolvedValue({ data: { session: null }, error: { message: 'expired' } });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'expired' }), { status: 400 })));
  render(<AuthCallbackClient />);
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/login/error?reason=exchange_failed'));
  expect(window.alert).not.toHaveBeenCalled();
});
