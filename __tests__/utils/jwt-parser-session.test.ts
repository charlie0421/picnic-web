// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.picnic.fan/ko/vote"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserClient } from '@supabase/ssr';
import { createBrowserSessionCookies } from '@/lib/supabase/browser-session-cookies';
import { getInstantUserFromCookies, getTokenExpiry } from '@/utils/jwt-parser';
import { AuthServer, cookiePairs, encoded, nowSeconds, session, STORAGE_KEY, SUPABASE_URL, VERIFIER_KEY, type FixtureSession } from '../helpers/auth-session-fixture';

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const put = (value: FixtureSession, scope: 'host' | 'shared') =>
  cookiePairs(value).forEach(([name, text]) => { document.cookie = `${name}=${text}; Path=/; Max-Age=1000${scope === 'shared' ? '; Domain=.picnic.fan' : ''}`; });
const clear = () => {
  for (const name of new Set(document.cookie.split('; ').map((pair) => pair.split('=')[0]))) {
    document.cookie = `${name}=; Path=/; Max-Age=0`;
    document.cookie = `${name}=; Path=/; Domain=.picnic.fan; Max-Age=0`;
  }
};
const sdkUser = async () => {
  const { getAll, setAll } = createBrowserSessionCookies(document, window.location);
  const client = createBrowserClient(SUPABASE_URL, 'anon-key', {
    isSingleton: false, auth: { autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch: new AuthServer(null).fetch as typeof fetch }, cookies: { getAll, setAll },
  });
  return (await client.auth.getSession()).data.session?.user.id ?? null;
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
  clear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  clear();
});

describe('the instant user is the user of the SDK', () => {
  const shapes = [['one cookie', 0], ['chunks', 4000]] as const;
  for (const [oldShape, oldPadding] of shapes) for (const [newShape, newPadding] of shapes) for (const scope of ['host', 'shared'] as const) {
    it(`after an account switch: old ${oldShape}, new ${newShape} (${scope})`, async () => {
      put(session('a', nowSeconds() + 600, { padding: oldPadding, userId: A, name: 'A' }), scope === 'host' ? 'shared' : 'host');
      put(session('b', nowSeconds() + 3600, { padding: newPadding, userId: B, name: 'B' }), scope);
      expect(getInstantUserFromCookies()?.id).toBe(B);
      expect(await sdkUser()).toBe(B);
      expect(getTokenExpiry()!.getTime()).toBeGreaterThan(Date.now() + 1800_000);
    });
  }

  it('reads an ordinary session', async () => {
    put(session('a', nowSeconds() + 600, { padding: 4000, userId: A }), 'host');
    expect(getInstantUserFromCookies()?.id).toBe(A);
    expect(await sdkUser()).toBe(A);
  });

  it.each([['no rest', null], ['the rest of another account', A]])('reads a first chunk with %s as the account of its token', async (_label, rest) => {
    const [first] = cookiePairs(session('b', nowSeconds() + 3600, { padding: 4000, userId: B, name: 'B' }));
    document.cookie = `${first[0]}=${first[1]}; Path=/; Max-Age=1000`;
    if (rest) document.cookie = `${STORAGE_KEY}.1=${cookiePairs(session('a', nowSeconds() + 600, { padding: 4000, userId: rest, name: 'A' }))[1][1]}; Path=/; Max-Age=1000`;
    expect(getInstantUserFromCookies()).toMatchObject({ id: B, user_metadata: { name: 'B' } });
    expect(await sdkUser()).toBe(B);
  });

  it('shows nobody when the SDK sees nobody', async () => {
    document.cookie = `${STORAGE_KEY}=damaged; Path=/; Max-Age=1000`;
    document.cookie = `sb-auth-token=${encodeURIComponent(JSON.stringify(session('legacy', nowSeconds() + 600, { userId: A })))}; Path=/; Max-Age=1000`;
    expect(getInstantUserFromCookies()).toBeNull();
    expect(await sdkUser()).toBeNull();
  });

  it('does not take a verifier or another project for a session', () => {
    document.cookie = `${VERIFIER_KEY}=${encoded('v')}; Path=/; Max-Age=1000`;
    document.cookie = `sb-other-auth-token=${encoded(session('other', nowSeconds() + 600, { userId: B }))}; Path=/; Max-Age=1000`;
    expect(getInstantUserFromCookies()).toBeNull();
  });
});
