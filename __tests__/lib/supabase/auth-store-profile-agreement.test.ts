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

// hasLoadedMemberProfile 은 저장소 싱글턴을 읽는다. 시험에서는 각 시험의 접근자 상태를 돌려준다.
const storeRef = vi.hoisted(() => ({ state: null as any }));
vi.mock('@/lib/supabase/auth-store', () => ({
  AuthStore: { getInstance: () => ({ getState: () => storeRef.state }) },
}));

import { loadUserProfileImpl } from '@/lib/supabase/auth-store-profile';
import { hasLoadedMemberProfile } from '@/lib/required-agreement/handle-required-agreement';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  markProfileConfirmed,
} from '@/lib/supabase/auth-store-profile-confirmation';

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
  storeRef.state = state;
  return { accessor, state, updateState };
}

function respondOk(user: Record<string, unknown>) {
  (globalThis.fetch as any).mockResolvedValue({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => ({ success: true, user }),
  });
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

/**
 * 개발 환경 가짜 프로필은 동의 증거가 아니다. hasLoadedMemberProfile 은 /api/user/profile 의
 * 성공 응답으로 확인된 프로필일 때만 true 다.
 */
describe('loadUserProfileImpl — API 가 확인한 프로필만 동의 증거다', () => {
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
    ['code 없는 401', () => respond(401, { success: false, error: 'Unauthorized' })],
    ['code 없는 500', () => respond(500, { success: false, error: 'boom' })],
    ['네트워크 실패', () => (globalThis.fetch as any).mockRejectedValue(new TypeError('Failed to fetch'))],
  ])('%s: 가짜 프로필이 저장돼도 hasLoadedMemberProfile 은 false 다', async (_name, arrange) => {
    arrange();
    const { accessor, state } = createAccessor();

    await loadUserProfileImpl(accessor, USER_ID);
    expect(state.userProfile?.id).toBe(USER_ID);
    await expect(hasLoadedMemberProfile(USER_ID)).resolves.toBe(false);
  });

  it('200 성공이면 true 이고, 뒤의 실패한 로드는 다시 false 로 만든다', async () => {
    const { accessor, state } = createAccessor();
    respondOk({ id: USER_ID, email: 'fan@example.com', name: 'fan' });
    await loadUserProfileImpl(accessor, USER_ID);
    expect(state.userProfile?.id).toBe(USER_ID);
    await expect(hasLoadedMemberProfile(USER_ID)).resolves.toBe(true);

    // 404 는 프로필을 지우지 않지만, 확인 기록은 지운다.
    respond(404, { success: false, error: 'missing' });
    await expect(loadUserProfileImpl(accessor, USER_ID)).resolves.toBeNull();
    expect(state.userProfile?.id).toBe(USER_ID);
    await expect(hasLoadedMemberProfile(USER_ID)).resolves.toBe(false);
  });

  it('성공 뒤 개발 환경 가짜 프로필로 바뀌면 false 다', async () => {
    const { accessor, state } = createAccessor();
    respondOk({ id: USER_ID, email: 'fan@example.com', name: 'fan' });
    await loadUserProfileImpl(accessor, USER_ID);
    await expect(hasLoadedMemberProfile(USER_ID)).resolves.toBe(true);

    respond(500, { success: false, error: 'boom' });
    await loadUserProfileImpl(accessor, USER_ID);
    expect(state.userProfile?.is_admin).toBe(true);
    await expect(hasLoadedMemberProfile(USER_ID)).resolves.toBe(false);
  });

  it('성공 뒤 탈퇴 계정 응답이 오면 확인 기록을 지운다', async () => {
    const { accessor, state } = createAccessor();
    respondOk({ id: USER_ID, email: 'fan@example.com', name: 'fan' });
    await loadUserProfileImpl(accessor, USER_ID);
    await expect(hasLoadedMemberProfile(USER_ID)).resolves.toBe(true);

    // 로그인 화면에 있으면 이동하지 않는다(jsdom 은 화면 이동을 지원하지 않는다).
    window.history.replaceState(null, '', '/ko/login');
    respondOk({ id: USER_ID, email: 'fan@example.com', name: 'fan', deleted_at: '2026-12-01T00:00:00Z' });
    await expect(loadUserProfileImpl(accessor, USER_ID)).resolves.toBeNull();
    // 시험의 로그아웃 함수는 모의라 상태가 남는다. 그래도 동의 증거는 아니다.
    expect(state.userProfile?.id).toBe(USER_ID);
    await expect(hasLoadedMemberProfile(USER_ID)).resolves.toBe(false);
    window.history.replaceState(null, '', '/');
  });
});

/**
 * 사용자 A 의 로드가 저장소의 사용자가 B 로 바뀐 뒤 끝나면 결과를 버린다.
 * A 를 확인 기록에 쓰거나, A 의 프로필을 B 의 상태에 넣거나, B 를 로그아웃시키지 않는다.
 */
describe('loadUserProfileImpl — 사용자가 바뀐 뒤 끝난 이전 사용자의 로드는 버린다', () => {
  const OTHER_ID = '99999999-8888-4777-8666-555555555555';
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
    clearProfileConfirmation();
  });

  // fetch 응답을 미뤄 두고, 그사이 저장소를 확인된 B 로 바꾼 뒤 응답을 보낸다.
  async function loadForAThenSwitchToB(arrange: (resolve: (value: unknown) => void, reject: (e: unknown) => void) => void) {
    let resolveFetch!: (value: unknown) => void;
    let rejectFetch!: (e: unknown) => void;
    (globalThis.fetch as any).mockImplementation(
      () => new Promise((resolve, reject) => { resolveFetch = resolve; rejectFetch = reject; }),
    );
    const ctx = createAccessor();
    const pending = loadUserProfileImpl(ctx.accessor, USER_ID);

    const profileB = { id: OTHER_ID, nickname: 'B' };
    Object.assign(ctx.state, { user: { id: OTHER_ID, email: 'b@example.com' }, userProfile: profileB });
    markProfileConfirmed(OTHER_ID);
    ctx.updateState.mockClear();

    arrange(resolveFetch, rejectFetch);
    const result = await pending;
    return { ...ctx, result, profileB };
  }

  it('성공 응답: null 을 돌려주고 B 의 기록과 프로필을 그대로 둔다', async () => {
    const { result, state, updateState, profileB } = await loadForAThenSwitchToB((resolve) =>
      resolve({ ok: true, status: 200, statusText: 'OK', json: async () => ({ success: true, user: { id: USER_ID, name: 'A' } }) }),
    );

    expect(result).toBeNull();
    expect(updateState).not.toHaveBeenCalled();
    expect(state.userProfile).toBe(profileB);
    expect(getConfirmedProfileUserId()).toBe(OTHER_ID);
  });

  it('탈퇴 계정 응답: B 를 로그아웃시키지 않고 화면을 옮기지 않는다', async () => {
    const replaceSpy = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: { ...originalLocation, pathname: '/ko/vote', replace: replaceSpy } as any,
    });
    try {
      const { result, accessor, state, profileB } = await loadForAThenSwitchToB((resolve) =>
        resolve({
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => ({ success: true, user: { id: USER_ID, name: 'A', deleted_at: '2026-12-01T00:00:00Z' } }),
        }),
      );

      expect(result).toBeNull();
      expect(accessor.getSignOutFn).not.toHaveBeenCalled();
      expect(replaceSpy).not.toHaveBeenCalled();
      expect(state.userProfile).toBe(profileB);
      expect(getConfirmedProfileUserId()).toBe(OTHER_ID);
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, writable: true, value: originalLocation });
    }
  });

  it('개발 환경 가짜 프로필: Supabase 가 아직 A 를 돌려줘도 B 의 상태에 쓰지 않는다', async () => {
    const { result, state, updateState, profileB } = await loadForAThenSwitchToB((_resolve, reject) =>
      reject(new TypeError('Failed to fetch')),
    );

    expect(result).toBeNull();
    expect(updateState).not.toHaveBeenCalled();
    expect(state.userProfile).toBe(profileB);
    expect(getConfirmedProfileUserId()).toBe(OTHER_ID);
  });

  it('같은 사용자의 로드는 지금처럼 기록하고 프로필을 쓴다', async () => {
    const { accessor, state } = createAccessor();
    respondOk({ id: USER_ID, email: 'fan@example.com', name: 'fan' });

    const result = await loadUserProfileImpl(accessor, USER_ID);
    expect(result?.id).toBe(USER_ID);
    expect(state.userProfile?.id).toBe(USER_ID);
    expect(getConfirmedProfileUserId()).toBe(USER_ID);
  });
});
