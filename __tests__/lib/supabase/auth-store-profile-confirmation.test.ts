/**
 * PICNIC-3353 D12: hasLoadedMemberProfile 은 /api/user/profile 의 성공 응답으로 확인된 프로필일 때만 true 다.
 *
 * 확인 기록은 로그아웃, 다른 사용자로의 변경, 확인되지 않은 프로필로의 교체에서 지운다.
 * 같은 사용자의 재초기화로 프로필이 유지되면 기록도 유지한다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const supabaseAuth = vi.hoisted(() => ({
  getUser: vi.fn(),
  signOut: vi.fn(),
  onAuthStateChange: vi.fn(),
}));
vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: vi.fn(() => ({ auth: supabaseAuth, from: vi.fn() })),
}));
vi.mock('@/lib/supabase/auth-token-utils', () => ({ detectStoredAuthToken: vi.fn(() => false) }));
vi.mock('@/utils/storage', () => ({ setLastLoginInfo: vi.fn(), getProviderDisplayName: vi.fn((p: string) => p) }));
// 초기화의 쿠키 판정은 이 시험의 대상이 아니다.
vi.mock('@/lib/supabase/auth-store-auth', () => ({
  performInstantUserAuthImpl: vi.fn().mockResolvedValue(undefined),
  checkTokenStatusFromCookiesImpl: vi.fn().mockResolvedValue(undefined),
}));

import { AuthStore } from '@/lib/supabase/auth-store';
import { hasLoadedMemberProfile } from '@/lib/required-agreement/handle-required-agreement';

const U1 = '11111111-2222-4333-8444-555555555555';
const U2 = '66666666-7777-4888-9999-000000000000';

function profileOf(id: string) {
  return { id, email: `${id}@example.com`, nickname: 'fan' } as any;
}

async function signInConfirmed(store: AuthStore, userId: string) {
  store.updateState({ ...store.getState(), user: { id: userId } as any, isAuthenticated: true, isLoading: false, isInitialized: true });
  (globalThis.fetch as any).mockResolvedValueOnce(
    Response.json({ success: true, user: { id: userId, email: `${userId}@example.com`, name: 'fan' } }),
  );
  await store.loadUserProfile(userId);
}

describe('AuthStore — 프로필 확인 기록', () => {
  let store: AuthStore;

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
    supabaseAuth.signOut.mockResolvedValue({ error: null });
    supabaseAuth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    (AuthStore as any).instance = null;
    store = AuthStore.getInstance();
  });

  afterEach(() => {
    (AuthStore as any).instance = null;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('API 성공 응답으로 저장된 프로필이면 true 다', async () => {
    await signInConfirmed(store, U1);
    expect(store.getState().userProfile?.id).toBe(U1);
    await expect(hasLoadedMemberProfile(U1)).resolves.toBe(true);
  });

  it('같은 사용자의 재초기화로 프로필이 유지되면 기록도 유지한다', async () => {
    await signInConfirmed(store, U1);
    store.updateState({ ...store.getState(), isLoading: false, isInitialized: true });
    await expect(hasLoadedMemberProfile(U1)).resolves.toBe(true);
  });

  it('로그아웃하면 기록을 지운다. 다시 들어온 같은 사용자의 확인되지 않은 프로필은 증거가 아니다', async () => {
    await signInConfirmed(store, U1);
    await store.getState().signOut();
    expect(store.getState().user).toBeNull();
    await expect(hasLoadedMemberProfile(U1)).resolves.toBe(false);

    // API 확인 없이 같은 id 의 프로필이 놓인 경우
    store.updateState({ ...store.getState(), user: { id: U1 } as any, userProfile: profileOf(U1), isAuthenticated: true });
    await expect(hasLoadedMemberProfile(U1)).resolves.toBe(false);
  });

  it('저장소의 사용자가 다른 사용자로 바뀌면 기록을 지운다', async () => {
    await signInConfirmed(store, U1);
    // 프로필이 남아 있어도 사용자가 바뀌면 그 프로필의 확인은 무효다.
    store.updateState({ ...store.getState(), user: { id: U2 } as any });
    store.updateState({ ...store.getState(), user: { id: U1 } as any });
    expect(store.getState().userProfile?.id).toBe(U1);
    await expect(hasLoadedMemberProfile(U1)).resolves.toBe(false);
    await expect(hasLoadedMemberProfile(U2)).resolves.toBe(false);
  });
});
