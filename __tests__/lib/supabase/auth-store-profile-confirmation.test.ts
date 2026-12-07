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
import { detectStoredAuthToken } from '@/lib/supabase/auth-token-utils';
import { performInstantUserAuthImpl } from '@/lib/supabase/auth-store-auth';
import { setLastLoginInfo } from '@/utils/storage';
import { hasLoadedMemberProfile } from '@/lib/required-agreement/handle-required-agreement';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  getProfileConfirmationEpoch,
  invalidateProfileConfirmation,
  markProfileConfirmed,
  subscribeProfileConfirmation as subscribe,
  watchProfileConfirmation,
} from '@/lib/supabase/auth-store-profile-confirmation';

describe('프로필 확인 기록 — 세션 세대(invalidateProfileConfirmation)', () => {
  beforeEach(() => clearProfileConfirmation());
  afterEach(() => clearProfileConfirmation());

  it('세대를 1 올리고 기록을 지운다. 기록이 이미 비어 있어도 올린다', () => {
    markProfileConfirmed(U1);
    const before = getProfileConfirmationEpoch();
    invalidateProfileConfirmation();
    expect(getProfileConfirmationEpoch()).toBe(before + 1);
    expect(getConfirmedProfileUserId()).toBeNull();
    invalidateProfileConfirmation();
    expect(getProfileConfirmationEpoch()).toBe(before + 2);
  });

  it('감시자를 구독자보다 먼저 부른다', () => {
    markProfileConfirmed(U1);
    const order: string[] = [];
    const stopListen = subscribe(() => order.push('listener'));
    const stopWatch = watchProfileConfirmation(U1, () => order.push('watcher'));
    invalidateProfileConfirmation();
    expect(order).toEqual(['watcher', 'listener']);
    stopListen();
    stopWatch();
  });

  it('기록하거나 지우는 것만으로는 세대가 바뀌지 않는다', () => {
    const before = getProfileConfirmationEpoch();
    markProfileConfirmed(U1);
    clearProfileConfirmation();
    markProfileConfirmed(U2);
    clearProfileConfirmation(U2);
    expect(getProfileConfirmationEpoch()).toBe(before);
  });
});

describe('프로필 확인 기록 — 구독', () => {
  const unsubscribers: (() => void)[] = [];
  const listen = (listener: () => void = vi.fn()) => {
    unsubscribers.push(subscribe(listener));
    return listener;
  };

  beforeEach(() => clearProfileConfirmation());
  afterEach(() => {
    unsubscribers.splice(0).forEach((stop) => stop());
    clearProfileConfirmation();
  });

  it('기록하면 구독자를 동기로 부르고, 지워도 부른다', () => {
    const seen: (string | null)[] = [];
    listen(() => seen.push(getConfirmedProfileUserId()));
    markProfileConfirmed(U1);
    expect(seen).toEqual([U1]);
    clearProfileConfirmation(U1);
    expect(seen).toEqual([U1, null]);
    markProfileConfirmed(U1);
    markProfileConfirmed(U2);
    clearProfileConfirmation();
    expect(seen).toEqual([U1, null, U1, U2, null]);
  });

  it('값이 바뀌지 않으면 부르지 않는다', () => {
    const listener = listen();
    clearProfileConfirmation();
    clearProfileConfirmation(U1);
    expect(listener).not.toHaveBeenCalled();
    markProfileConfirmed(U1);
    markProfileConfirmed(U1);
    expect(listener).toHaveBeenCalledTimes(1);
    clearProfileConfirmation(U2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getConfirmedProfileUserId()).toBe(U1);
  });

  it('구독을 끊으면 더 부르지 않는다', () => {
    const listener = vi.fn();
    const stop = subscribe(listener);
    markProfileConfirmed(U1);
    stop();
    clearProfileConfirmation();
    markProfileConfirmed(U2);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('예외를 던지는 구독자가 있어도 다음 구독자를 부르고 호출자에게 던지지 않는다', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    listen(() => { throw new Error('boom'); });
    const next = listen();
    expect(() => markProfileConfirmed(U1)).not.toThrow();
    expect(next).toHaveBeenCalledTimes(1);
    expect(() => clearProfileConfirmation()).not.toThrow();
    expect(next).toHaveBeenCalledTimes(2);
    expect(getConfirmedProfileUserId()).toBeNull();
    error.mockRestore();
  });
});

describe('프로필 확인 기록 — watchProfileConfirmation', () => {
  const stops: (() => void)[] = [];
  const watch = (userId: string, onLost: () => void) => {
    const stop = watchProfileConfirmation(userId, onLost);
    stops.push(stop);
    return stop;
  };

  beforeEach(() => clearProfileConfirmation());
  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    clearProfileConfirmation();
  });

  it('부를 때 기록이 그 사용자가 아니면 onLost 를 동기로 한 번 부르고, 반환값은 아무것도 하지 않는다', () => {
    const onLost = vi.fn();
    const stop = watch(U1, onLost);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(() => stop()).not.toThrow();
    markProfileConfirmed(U1);
    clearProfileConfirmation();
    expect(onLost).toHaveBeenCalledTimes(1);

    const other = vi.fn();
    markProfileConfirmed(U2);
    watch(U1, other);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('기록이 지워지면 지우는 호출 안에서 onLost 를 한 번 부르고 감시를 멈춘다', () => {
    markProfileConfirmed(U1);
    const seen: (string | null)[] = [];
    watch(U1, () => seen.push(getConfirmedProfileUserId()));
    expect(seen).toEqual([]);
    clearProfileConfirmation(U1);
    // 지우는 호출이 돌아오기 전에 이미 불렸다.
    expect(seen).toEqual([null]);
    markProfileConfirmed(U1);
    clearProfileConfirmation();
    markProfileConfirmed(U2);
    expect(seen).toEqual([null]);
  });

  it('같은 사용자를 다시 기록하면 부르지 않고, 다른 사용자를 기록하면 부른다', () => {
    markProfileConfirmed(U1);
    const onLost = vi.fn();
    watch(U1, onLost);
    markProfileConfirmed(U1);
    expect(onLost).not.toHaveBeenCalled();
    markProfileConfirmed(U2);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(getConfirmedProfileUserId()).toBe(U2);
  });

  it('반환값으로 감시를 멈추면 더 부르지 않는다. 여러 번 불러도 된다', () => {
    markProfileConfirmed(U1);
    const onLost = vi.fn();
    const stop = watch(U1, onLost);
    stop();
    stop();
    clearProfileConfirmation();
    markProfileConfirmed(U2);
    expect(onLost).not.toHaveBeenCalled();
  });

  it('구독자가 기록을 다시 같은 사용자로 되돌려도 한 번 잃은 기록은 onLost 로 알린다', () => {
    markProfileConfirmed(U1);
    // 먼저 등록된 구독자가 지워지는 즉시 같은 사용자를 다시 기록한다.
    const restore = subscribe(() => {
      if (getConfirmedProfileUserId() === null) markProfileConfirmed(U1);
    });
    const onLost = vi.fn();
    watch(U1, onLost);
    clearProfileConfirmation();
    restore();
    expect(getConfirmedProfileUserId()).toBe(U1);
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it('onLost 의 예외는 기록을 바꾼 쪽이나 다른 구독자에게 닿지 않는다(처음 확인 포함)', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => watch(U1, () => { throw new Error('first'); })).not.toThrow();

    markProfileConfirmed(U1);
    watch(U1, () => { throw new Error('boom'); });
    const next = vi.fn();
    const stopNext = subscribe(next);
    const other = vi.fn();
    watch(U1, other);
    expect(() => clearProfileConfirmation()).not.toThrow();
    expect(next).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
    expect(getConfirmedProfileUserId()).toBeNull();
    stopNext();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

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

  it('토큰 없이 시작한 경로도 다른 탭의 로그아웃(SIGNED_OUT)에서 기록을 지운다', async () => {
    await signInConfirmed(store, U1);
    const handler = supabaseAuth.onAuthStateChange.mock.calls.at(-1)![0];
    await handler('SIGNED_OUT', null);
    expect(getConfirmedProfileUserId()).toBeNull();
  });

  it('(e) 토큰 없이 시작한 경로의 SIGNED_IN·TOKEN_REFRESHED 는 예전처럼 재인증하고 최근 로그인을 기록한다', async () => {
    await signInConfirmed(store, U1);
    const handler = supabaseAuth.onAuthStateChange.mock.calls.at(-1)![0];
    vi.mocked(performInstantUserAuthImpl).mockClear();
    vi.mocked(setLastLoginInfo).mockClear();
    await handler('SIGNED_IN', { user: { id: U1, app_metadata: { provider: 'google' } } });
    expect(performInstantUserAuthImpl).toHaveBeenCalledTimes(1);
    expect(setLastLoginInfo).toHaveBeenCalledTimes(1);
    expect(getConfirmedProfileUserId()).toBe(U1);
    await handler('TOKEN_REFRESHED', { user: { id: U1, app_metadata: {} } });
    expect(performInstantUserAuthImpl).toHaveBeenCalledTimes(2);
    expect(getConfirmedProfileUserId()).toBe(U1);
  });

  it('(e) 토큰 없이 시작한 경로도 다른 사용자의 SIGNED_IN 에서 await 전에 기록을 지운다', async () => {
    await signInConfirmed(store, U1);
    const handler = supabaseAuth.onAuthStateChange.mock.calls.at(-1)![0];
    const onLost = vi.fn();
    watchProfileConfirmation(U1, onLost);
    vi.mocked(performInstantUserAuthImpl).mockClear();
    const pending = handler('SIGNED_IN', { user: { id: U2, app_metadata: { provider: 'google' } } });
    expect(getConfirmedProfileUserId()).toBeNull();
    expect(onLost).toHaveBeenCalledTimes(1);
    await pending;
    expect(performInstantUserAuthImpl).toHaveBeenCalledTimes(1);
  });

  it('(e) 토큰 없이 시작한 경로도 세션을 읽지 못한 INITIAL_SESSION(null)에서는 기록을 지우지 않는다', async () => {
    await signInConfirmed(store, U1);
    const handler = supabaseAuth.onAuthStateChange.mock.calls.at(-1)![0];
    void handler('INITIAL_SESSION', null);
    expect(getConfirmedProfileUserId()).toBe(U1);
  });

  it('(세대) 같은 사용자의 이벤트·세션 없는 INITIAL_SESSION 은 세대를 바꾸지 않고, SIGNED_OUT·다른 사용자의 세션은 바꾼다', async () => {
    await signInConfirmed(store, U1);
    const handler = supabaseAuth.onAuthStateChange.mock.calls.at(-1)![0];
    const same = { user: { id: U1, app_metadata: { provider: 'google' } } };
    const start = getProfileConfirmationEpoch();
    for (const event of ['INITIAL_SESSION', 'SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED']) {
      await handler(event, same);
    }
    await handler('INITIAL_SESSION', null);
    expect(getProfileConfirmationEpoch()).toBe(start);
    expect(getConfirmedProfileUserId()).toBe(U1);

    void handler('SIGNED_OUT', null);
    expect(getProfileConfirmationEpoch()).toBe(start + 1);
  });

  it('(세대) 기록이 비어 있어도 저장소 사용자와 다른 사용자의 세션이면 세대를 바꾼다', async () => {
    await signInConfirmed(store, U1);
    clearProfileConfirmation();
    const handler = supabaseAuth.onAuthStateChange.mock.calls.at(-1)![0];
    const start = getProfileConfirmationEpoch();
    void handler('SIGNED_IN', { user: { id: U2, app_metadata: {} } });
    expect(getProfileConfirmationEpoch()).toBe(start + 1);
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

// 쿠키에 토큰이 있으면 저장소는 쿠키로 바로 인증한다. 그 경로도 인증 이벤트를 받아야
// 다른 탭에서 바뀐 사용자(BroadcastChannel 로 오는 SIGNED_IN·SIGNED_OUT)를 따라가고 기록을 지운다.
describe('AuthStore — 저장된 토큰으로 시작한 경로의 인증 이벤트(D12)', () => {
  let store: AuthStore;
  const handler = () => supabaseAuth.onAuthStateChange.mock.calls.at(-1)![0] as
    (event: string, session: unknown) => Promise<void>;

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
    supabaseAuth.onAuthStateChange.mockReset();
    supabaseAuth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
    vi.mocked(performInstantUserAuthImpl).mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(detectStoredAuthToken).mockReturnValueOnce(true);
    (AuthStore as any).instance = null;
    store = AuthStore.getInstance();
  });

  afterEach(() => {
    (AuthStore as any).instance = null;
    clearProfileConfirmation();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('쿠키로 바로 인증하면서 인증 이벤트도 구독한다', () => {
    expect(performInstantUserAuthImpl).toHaveBeenCalledTimes(1);
    expect(supabaseAuth.onAuthStateChange).toHaveBeenCalledTimes(1);
  });

  it('(a) 다른 사용자의 SIGNED_IN 은 콜백 안에서 동기로 기록을 지우고 감시자를 부른다', async () => {
    await signInConfirmed(store, U1);
    const onLost = vi.fn();
    const stop = watchProfileConfirmation(U1, onLost);
    vi.mocked(performInstantUserAuthImpl).mockClear();
    void handler()('SIGNED_IN', { user: { id: U2, app_metadata: { provider: 'google' } } });
    // await 없이 바로 확인한다.
    expect(getConfirmedProfileUserId()).toBeNull();
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(performInstantUserAuthImpl).not.toHaveBeenCalled();
    stop();
  });

  it('(b) 같은 사용자의 SIGNED_IN·TOKEN_REFRESHED 는 기록을 두고 재인증·최근 로그인 기록·구독자 알림을 하지 않는다', async () => {
    await signInConfirmed(store, U1);
    const before = store.getState();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    listener.mockClear();
    vi.mocked(performInstantUserAuthImpl).mockClear();
    vi.mocked(setLastLoginInfo).mockClear();
    // 재인증이 불리면 실제처럼 새 사용자 객체로 상태를 바꾼다.
    const reauth = async (s: any) => {
      s.updateState({ ...s.getState(), user: { id: U1 } as any });
    };
    vi.mocked(performInstantUserAuthImpl).mockImplementationOnce(reauth).mockImplementationOnce(reauth);
    const session = { user: { id: U1, app_metadata: { provider: 'google' } } };
    await handler()('SIGNED_IN', session);
    await handler()('TOKEN_REFRESHED', session);
    expect(getConfirmedProfileUserId()).toBe(U1);
    expect(performInstantUserAuthImpl).not.toHaveBeenCalled();
    expect(setLastLoginInfo).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    expect(store.getState()).toBe(before);
    unsubscribe();
    // 쓰이지 않은 1회 구현이 다음 시험에 남지 않게 되돌린다.
    vi.mocked(performInstantUserAuthImpl).mockReset().mockResolvedValue(undefined);
  });

  it('(d) 세션을 읽지 못한 INITIAL_SESSION(null)은 기록을 지우지 않는다(로그인은 유지된다)', async () => {
    // auth-js 는 첫 세션 읽기가 재시도 가능한 오류로 실패하면 세션을 지우지 않고 INITIAL_SESSION 에 null 을 준다.
    // 세션이 정말 없어졌으면 SIGNED_OUT 이 따로 온다((c)).
    await signInConfirmed(store, U1);
    const onLost = vi.fn();
    const stop = watchProfileConfirmation(U1, onLost);
    void handler()('INITIAL_SESSION', null);
    expect(getConfirmedProfileUserId()).toBe(U1);
    expect(onLost).not.toHaveBeenCalled();
    stop();
  });

  it('(c) 다른 탭이 로그아웃하면(SIGNED_OUT) 기록을 동기로 지우고 감시자를 부른다', async () => {
    await signInConfirmed(store, U1);
    const onLost = vi.fn();
    watchProfileConfirmation(U1, onLost);
    void handler()('SIGNED_OUT', null);
    expect(getConfirmedProfileUserId()).toBeNull();
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it('(세대) 같은 사용자의 이벤트·세션 없는 INITIAL_SESSION 은 세대를 바꾸지 않는다', async () => {
    await signInConfirmed(store, U1);
    const start = getProfileConfirmationEpoch();
    const same = { user: { id: U1, app_metadata: {} } };
    for (const event of ['INITIAL_SESSION', 'SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED']) {
      void handler()(event, same);
    }
    void handler()('INITIAL_SESSION', null);
    expect(getProfileConfirmationEpoch()).toBe(start);
    expect(getConfirmedProfileUserId()).toBe(U1);
  });

  it('(세대) SIGNED_OUT 과 다른 사용자의 세션은 세대를 바꾼다. 저장소 사용자는 그대로라도 그렇다', async () => {
    await signInConfirmed(store, U1);
    const start = getProfileConfirmationEpoch();
    void handler()('SIGNED_IN', { user: { id: U2, app_metadata: {} } });
    expect(getProfileConfirmationEpoch()).toBe(start + 1);
    // 저장된 토큰 경로는 재인증하지 않아 저장소 사용자는 U1 로 남는다. 기록이 비어도 다른 사용자다.
    expect(store.getState().user?.id).toBe(U1);
    void handler()('TOKEN_REFRESHED', { user: { id: U2, app_metadata: {} } });
    expect(getProfileConfirmationEpoch()).toBe(start + 2);
    void handler()('SIGNED_OUT', null);
    expect(getProfileConfirmationEpoch()).toBe(start + 3);
  });

  describe('진행 중인 프로필 요청과 세대', () => {
    let answer: (response: Response) => void = () => {};

    async function startLoad() {
      store.updateState({ ...store.getState(), user: { id: U1 } as any, isAuthenticated: true, isLoading: false, isInitialized: true });
      (globalThis.fetch as any).mockImplementationOnce(
        () => new Promise<Response>((resolve) => { answer = resolve; }),
      );
      const pending = store.loadUserProfile(U1);
      // fetch 가 불릴 때까지 기다린다.
      await Promise.resolve();
      expect(globalThis.fetch).toHaveBeenCalledWith('/api/user/profile', expect.anything());
      return pending;
    }
    const okFor = (id: string) => Response.json({ success: true, user: { id, email: `${id}@example.com`, name: 'fan' } });

    it('응답 전에 SIGNED_OUT 이 오면 늦은 200 을 버린다(기록은 비어 있다)', async () => {
      const pending = startLoad();
      await Promise.resolve();
      void handler()('SIGNED_OUT', null);
      answer(okFor(U1));
      await expect(pending).resolves.toBeNull();
      expect(getConfirmedProfileUserId()).toBeNull();
      expect(store.getState().userProfile).toBeNull();
    });

    it('응답 전에 다른 사용자의 SIGNED_IN 이 오면 늦은 200 을 버린다(저장소 사용자는 그대로)', async () => {
      const pending = startLoad();
      await Promise.resolve();
      void handler()('SIGNED_IN', { user: { id: U2, app_metadata: {} } });
      expect(store.getState().user?.id).toBe(U1);
      answer(okFor(U1));
      await expect(pending).resolves.toBeNull();
      expect(getConfirmedProfileUserId()).toBeNull();
    });

    it('세대가 바뀐 뒤의 로드는 진행 중인 이전 요청을 재사용하지 않고, 이전 요청의 늦은 답은 새 기록을 지우지 않는다', async () => {
      const stale = startLoad();
      await Promise.resolve();
      const answerStale = answer;
      // 다른 탭이 로그아웃한 뒤 같은 회원으로 다시 로그인했다. 다시 로그인은 세대를 바꾸지 않는다.
      void handler()('SIGNED_OUT', null);
      void handler()('SIGNED_IN', { user: { id: U1, app_metadata: {} } });
      const fresh = startLoad();
      await Promise.resolve();
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      answer(okFor(U1));
      await expect(fresh).resolves.toMatchObject({ id: U1 });
      expect(getConfirmedProfileUserId()).toBe(U1);

      answerStale(okFor(U1));
      await expect(stale).resolves.toBeNull();
      expect(getConfirmedProfileUserId()).toBe(U1);
    });

    it('세대가 바뀐 이전 요청이 늦게 실패해도(예외 경로) 뒤의 로드가 남긴 기록을 지우지 않는다', async () => {
      store.updateState({ ...store.getState(), user: { id: U1 } as any, isAuthenticated: true, isLoading: false, isInitialized: true });
      let failStale: (error: Error) => void = () => {};
      (globalThis.fetch as any).mockImplementationOnce(
        () => new Promise<Response>((_resolve, reject) => { failStale = reject; }),
      );
      const stale = store.loadUserProfile(U1);
      await Promise.resolve();
      void handler()('SIGNED_OUT', null);
      const fresh = startLoad();
      await Promise.resolve();
      answer(okFor(U1));
      await expect(fresh).resolves.toMatchObject({ id: U1 });

      failStale(new Error('network'));
      await expect(stale).resolves.toBeNull();
      expect(getConfirmedProfileUserId()).toBe(U1);
    });

    it('사이에 이벤트가 없으면(같은 사용자의 이벤트만 있으면) 200 으로 기록한다', async () => {
      const pending = startLoad();
      await Promise.resolve();
      void handler()('TOKEN_REFRESHED', { user: { id: U1, app_metadata: {} } });
      answer(okFor(U1));
      await expect(pending).resolves.toMatchObject({ id: U1 });
      expect(getConfirmedProfileUserId()).toBe(U1);
    });
  });
});
