// @vitest-environment node
import { createRequire } from 'module';
import path from 'path';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPPORTED_LANGUAGES } from '@/config/settings';
import { decideLocaleRoute } from '@/lib/i18n/locale-routing';

class RedirectSignal extends Error {
  constructor(public readonly url: string) { super(url); }
}
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new RedirectSignal(url); } }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/components/client/auth/login/LoginErrorView', () => ({ LoginErrorView: () => null }));

import CallbackPage from '@/app/(bare)/auth/callback/page';
import ProviderCallbackPage from '@/app/(bare)/auth/callback/[provider]/page';
import { GET as v1Callback } from '@/app/api/auth/v1/callback/route';
import { metadata } from '@/app/[lang]/(auth)/login/error/page';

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

  it('the address of the old 404 leads to the screen, in every language', async () => {
    const config = createRequire(import.meta.url)(path.join(process.cwd(), 'next.config.js')) as { redirects: () => Promise<{ source: string; destination: string; permanent: boolean }[]> };
    const old = (await config.redirects()).filter(({ source }) => source.includes('auth-code-error'));
    expect(old).toEqual([
      { source: '/auth/auth-code-error', destination: '/login/error', permanent: false },
      { source: `/:lang(${SUPPORTED_LANGUAGES.join('|')})/auth/auth-code-error`, destination: '/:lang/login/error', permanent: false },
    ]);
  });

  it('search engines do not list the screen', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
