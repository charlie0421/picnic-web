import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ client: vi.fn(), signIn: vi.fn(), from: vi.fn() }));
vi.mock('@supabase/ssr', () => ({ createServerClient: mocks.client }));
import { POST } from '@/app/api/auth/review-login/route';

const origin = 'https://www.picnic.fan';
const email = 'review@example.invalid';
const id = '1e4bd3f6-a6cf-427c-894e-3fc87ef37641';
let profile: { is_admin: boolean; is_super_admin: boolean } | null;
function submit(mail = email, source = origin) {
  return POST(new NextRequest(origin + '/api/auth/review-login', {
    method: 'POST', headers: { origin: source, host: 'www.picnic.fan' },
    body: new URLSearchParams({ email: mail, password: 'fixture-only' }),
  }));
}
beforeEach(() => {
  vi.stubEnv('PORTONE_REVIEW_LOGIN_EMAIL', email);
  vi.stubEnv('PORTONE_REVIEWER_USER_ID', id);
  vi.stubEnv('PORTONE_REVIEW_TEST_CHANNEL_KEY', 'test-channel');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.supabase.co');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-fixture');
  profile = { is_admin: false, is_super_admin: false };
  mocks.client.mockImplementation((_url, _key, { cookies }) => {
    mocks.signIn.mockImplementation(async () => {
      cookies.setAll([{ name: 'sb-fixture-auth-token', value: 'fixture-new-token', options: { path: '/' } }]);
      return { data: { user: { id }, session: { user: { id } } }, error: null };
    });
    return { auth: { signInWithPassword: mocks.signIn }, from: mocks.from };
  });
  mocks.from.mockImplementation(() => {
    const q = { select: vi.fn(() => q), eq: vi.fn(() => q), is: vi.fn(() => q),
      maybeSingle: vi.fn(async () => ({ data: profile, error: null })) };
    return q;
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
describe('reviewer password login', () => {
  it('opens the Korean storefront and sets a session only for the active non-admin reviewer', async () => {
    const r = await submit();
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe(origin + '/ko/star-candy');
    expect(r.headers.get('set-cookie')).toContain('sb-fixture-auth-token');
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(mocks.signIn).toHaveBeenCalledWith({ email, password: 'fixture-only' });
    expect(mocks.from).toHaveBeenCalledWith('user_profiles');
  });
  it.each(['PORTONE_REVIEW_LOGIN_EMAIL','PORTONE_REVIEWER_USER_ID','PORTONE_REVIEW_TEST_CHANNEL_KEY'])('closes when %s is unset', async key => {
    vi.stubEnv(key, '');
    expect((await submit()).status).toBe(404);
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it('rejects a cross-origin submission before authentication', async () => {
    expect((await submit(email,'https://different.example')).status).toBe(403);
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it('never submits another email to the identity provider', async () => {
    const r = await submit('other@example.invalid');
    expect(r.headers.get('set-cookie')).toBeNull();
    expect(r.headers.get('location')).toBe(origin + '/ko/review-login?error=1');
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it.each(['wrong-id', 'admin', 'super-admin', 'missing-profile', 'bad-password'])('discards staged cookies for %s', async kind => {
    if (kind === 'wrong-id') vi.stubEnv('PORTONE_REVIEWER_USER_ID', 'another-id');
    if (kind === 'admin') profile!.is_admin = true;
    if (kind === 'super-admin') profile!.is_super_admin = true;
    if (kind === 'missing-profile') profile = null;
    if (kind === 'bad-password') mocks.client.mockReturnValue({ auth: { signInWithPassword: async () => ({ data: {}, error: Error('private') }) } });
    const r = await submit();
    expect(r.headers.get('set-cookie')).toBeNull();
    expect(r.headers.get('location')).toBe(origin + '/ko/review-login?error=1');
  });
});
