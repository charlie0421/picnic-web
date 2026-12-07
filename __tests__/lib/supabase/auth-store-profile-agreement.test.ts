/**
 * PICNIC-3353 D12: 프로필은 /api/user/profile 이 200 일 때만 저장한다.
 *
 * 동의 관문의 거절(503 REQUIRED_AGREEMENT_UNAVAILABLE, 401 UNAUTHORIZED)에는 개발 환경의
 * 가짜 프로필도 만들지 않는다. 가짜 프로필이 있으면 hasLoadedMemberProfile 이 true 가 되어
 * 동의 여부를 모르는 회원의 읽기·쓰기가 시작된다. 그 밖의 실패는 지금처럼 가짜 프로필을 만든다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthStoreAccessor } from '@/lib/supabase/auth-store-types';

vi.mock('@/lib/supabase/auth-store-types', async () => {
  const actual = await vi.importActual<any>('@/lib/supabase/auth-store-types');
  return { ...actual, debugLog: vi.fn() };
});

import { loadUserProfileImpl } from '@/lib/supabase/auth-store-profile';

const USER_ID = '11111111-2222-4333-8444-555555555555';

function createAccessor() {
  const state: any = {
    session: null,
    user: { id: USER_ID, email: 'fan@example.com' },
    userProfile: null,
    isAuthenticated: true,
    isLoading: false,
    isInitialized: true,
    signOut: vi.fn(),
    loadUserProfile: vi.fn(),
  };
  const getUser = vi.fn().mockResolvedValue({ data: { user: { id: USER_ID, email: 'fan@example.com', user_metadata: {} } } });
  const updateState = vi.fn((next: any) => Object.assign(state, next));
  const accessor: AuthStoreAccessor = {
    getSupabaseClient: vi.fn(() => ({ auth: { getUser } }) as any),
    getState: vi.fn(() => state),
    updateState,
    getSignOutFn: vi.fn(() => vi.fn()),
    getLoadUserProfileFn: vi.fn(() => vi.fn()),
    getIsAuthEvaluating: vi.fn(() => false),
    setIsAuthEvaluating: vi.fn(),
    getLastExpiryWarningKey: vi.fn(() => null),
    setLastExpiryWarningKey: vi.fn(),
    loadUserProfile: vi.fn(),
    getProfileLoadPromises: vi.fn(() => new Map()),
  };
  return { accessor, state, updateState };
}

function respond(status: number, body: unknown) {
  (globalThis.fetch as any).mockResolvedValue({
    ok: false,
    status,
    statusText: 'x',
    json: async () => body,
  });
}

describe('loadUserProfileImpl — 동의 관문 거절에는 개발 환경 가짜 프로필을 만들지 않는다', () => {
  let originalFetch: typeof globalThis.fetch | undefined;

  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'development');
    originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn() as any;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (originalFetch) globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it.each([
    [503, 'REQUIRED_AGREEMENT_UNAVAILABLE'],
    [401, 'UNAUTHORIZED'],
  ])('%i %s: null 을 돌려주고 프로필을 저장하지 않는다', async (status, code) => {
    respond(status, { success: false, error: 'x', code });
    const { accessor, state, updateState } = createAccessor();

    await expect(loadUserProfileImpl(accessor, USER_ID)).resolves.toBeNull();
    expect(updateState).not.toHaveBeenCalled();
    expect(state.userProfile).toBeNull();
  });

  it('code 없는 500 은 지금처럼 개발 환경 가짜 프로필을 만든다', async () => {
    respond(500, { success: false, error: 'boom' });
    const { accessor, state } = createAccessor();

    const result = await loadUserProfileImpl(accessor, USER_ID);
    expect(result?.id).toBe(USER_ID);
    expect(state.userProfile?.id).toBe(USER_ID);
  });
});
