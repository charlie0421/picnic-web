// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decideLocaleRoute } from '@/lib/i18n/locale-routing';

class RedirectSignal extends Error {
  constructor(public readonly url: string) { super(url); }
}
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new RedirectSignal(url); } }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/components/client/auth/login/LoginErrorView', () => ({ LoginErrorView: () => null }));

import CallbackPage from '@/app/(bare)/auth/callback/page';
import ProviderCallbackPage from '@/app/(bare)/auth/callback/[provider]/page';
import { GET as v1Callback, POST as v1Post } from '@/app/api/auth/v1/callback/route';
import { metadata } from '@/app/[lang]/(auth)/login/error/page';
import OldErrorPage from '@/app/[lang]/(auth)/auth/auth-code-error/page';

const target = async (run: () => unknown) => {
  try { await run(); } catch (error) { if (error instanceof RedirectSignal) return error.url; throw error; }
  throw new Error('redirect() was not called');
};

beforeEach(() => { vi.restoreAllMocks(); });

describe('every failed login ends on the login error screen', () => {
  it.each([
    [{}, 'exchange_failed'], [{ error: 'access_denied' }, 'cancelled'], [{ error: ['access_denied', 'x'] }, 'cancelled'], [{ error: 'server_error', error_description: 'Secret' }, 'exchange_failed'],
    [{ error: 'access_denied', error_code: 'user_banned' }, 'exchange_failed'],
  ])('a provider callback without a code: %j', async (params, reason) => {
    expect(await target(() => ProviderCallbackPage({ searchParams: Promise.resolve(params as Record<string, string | string[] | undefined>) }))).toBe(`/login/error?reason=${reason}`);
  });

  it('a general callback without a code', async () => {
    expect(await target(() => CallbackPage({ searchParams: Promise.resolve({}) }))).toBe('/login/error?reason=exchange_failed');
    expect(await target(() => CallbackPage({ searchParams: Promise.resolve({ error: 'access_denied' }) }))).toBe('/login/error?reason=cancelled');
    expect(await target(() => CallbackPage({ searchParams: Promise.resolve({ code: 'abc' }) }))).toBe('/auth/loading?code=abc');
  });

  it('the v1 proxy that cannot build its address', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://www.picnic.fan');
    const broken = { get url(): string { throw new Error('broken'); } } as unknown as NextRequest;
    expect((await v1Callback(broken)).headers.get('location')).toBe('https://www.picnic.fan/login/error?reason=exchange_failed');
    vi.unstubAllEnvs();
  });

  it('the language is added in front of the screen, and the reason stays', () => {
    expect(decideLocaleRoute('/login/error', { referer: null, host: 'www.picnic.fan', cookieLocale: 'ja', acceptLanguage: null })).toMatchObject({ type: 'redirect', pathname: '/ja/login/error' });
    expect(decideLocaleRoute('/ja/login/error', { referer: null, host: 'www.picnic.fan', cookieLocale: 'ko', acceptLanguage: null }).type).not.toBe('redirect');
  });

  it('the address of the old 404 leads to the screen without its query', async () => {
    expect(await target(() => OldErrorPage({ params: Promise.resolve({ lang: 'ja' }) }))).toBe('/ja/login/error?reason=exchange_failed');
    expect(decideLocaleRoute('/auth/auth-code-error', { referer: null, host: 'www.picnic.fan', cookieLocale: 'ja', acceptLanguage: null })).toMatchObject({ type: 'redirect', pathname: '/ja/auth/auth-code-error' });
  });

  it.each(['../../api/auth/v1/callback', '..', 'a/b', 'a?x=1', '%2e%2e', ''])('the v1 proxy does not build a path from the provider %j', async (provider) => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://www.picnic.fan');
    const query = new URLSearchParams({ code: 'c', provider });
    const response = await v1Callback(new NextRequest(`https://www.picnic.fan/api/auth/v1/callback?${query}`));
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get('location')!).pathname).toBe('/auth/callback/google');
    vi.unstubAllEnvs();
  });

  it('the v1 proxy turns a POST into a page visit, also when it fails', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://www.picnic.fan');
    const ok = await v1Post(new NextRequest('https://www.picnic.fan/api/auth/v1/callback?code=c&provider=apple', { method: 'POST' }));
    expect([ok.status, ok.headers.get('location')]).toEqual([303, 'https://www.picnic.fan/auth/callback/apple?code=c&provider=apple']);
    const broken = { get url(): string { throw new Error('broken'); } } as unknown as NextRequest;
    const failed = await v1Post(broken);
    expect([failed.status, failed.headers.get('location')]).toEqual([303, 'https://www.picnic.fan/login/error?reason=exchange_failed']);
    vi.unstubAllEnvs();
  });

  it('search engines do not list the screen', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
