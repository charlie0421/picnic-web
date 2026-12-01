// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.picnic.fan/ko/vote"}
import { beforeEach, describe, expect, it } from 'vitest';
import { clearAuthCookies } from '@/lib/supabase/storage-cleanup';
import { encoded, nowSeconds, session, STORAGE_KEY, VERIFIER_KEY } from '../../helpers/auth-session-fixture';

describe('clearAuthCookies on a picnic.fan host', () => {
  beforeEach(() => {
    for (const pair of document.cookie.split('; ')) {
      const name = pair.split('=')[0];
      document.cookie = `${name}=; Path=/; Max-Age=0`;
      document.cookie = `${name}=; Path=/; Domain=.picnic.fan; Max-Age=0`;
    }
  });

  it('removes the session and the verifier at both scopes', () => {
    for (const scope of ['', '; Domain=.picnic.fan']) {
      document.cookie = `${STORAGE_KEY}=${encoded(session('a', nowSeconds()))}; Path=/${scope}`;
      document.cookie = `${STORAGE_KEY}.0=chunk; Path=/${scope}`;
      document.cookie = `${VERIFIER_KEY}=${encoded('v')}; Path=/${scope}`;
    }
    expect(document.cookie.split('; ')).toHaveLength(6);
    clearAuthCookies();
    expect(document.cookie).toBe('');
  });

  it('does not remove other shared cookies', () => {
    document.cookie = 'other_session=1; Path=/; Domain=.picnic.fan';
    clearAuthCookies();
    expect(document.cookie).toContain('other_session=1');
  });
});
