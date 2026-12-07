/**
 * PICNIC-3353 D12: 필수 약관 동의 전에는 웹이 알림 권한을 묻거나 FCM 토큰을 등록하지 않는다.
 *
 * 조건은 회원 프로필이 로드됐는지다. `/api/user/profile` 은 동의 전 회원에게 403 이라
 * 프로필이 있으면 동의한 회원이다. 운영 빌드·기능 플래그 조건은 그대로 둔다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';

type AuthValue = { user: { id: string } | null; userProfile: { id: string } | null };
let auth: AuthValue = { user: null, userProfile: null };

type Session = { user: { id: string }; access_token: string };
type InvokeOptions = { body: unknown; headers?: Record<string, string> };
const sessionOf = (id: string): { data: { session: Session } } => ({
  data: { session: { user: { id }, access_token: `token-${id}` } },
});
const getSession = vi.fn(async () => sessionOf('user-1'));
// SDK 처럼 Authorization 이 없으면 호출 시점에 세션을 다시 읽어 붙인다. 실제로 실린 토큰을 기록한다.
const sentAuthorization: string[] = [];
const invoke = vi.fn(async (_name: string, options: InvokeOptions) => {
  const pinned = options.headers?.Authorization;
  sentAuthorization.push(pinned ?? `Bearer ${(await getSession()).data.session.access_token}`);
  return { data: null, error: null };
});
const onAuthStateChange = vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } }));
const getToken = vi.fn(async () => 'fcm-token');
const onMessage = vi.fn(() => vi.fn());
const requestPermission = vi.fn(async () => 'granted');
const register = vi.fn(async () => ({}));

vi.mock('@/lib/supabase/auth-provider', () => ({ useAuth: () => auth }));
vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({ auth: { getSession, onAuthStateChange }, functions: { invoke } }),
}));
vi.mock('firebase/app', () => ({ initializeApp: vi.fn(() => ({})), getApps: vi.fn(() => []) }));
vi.mock('firebase/messaging', () => ({
  isSupported: vi.fn(async () => true),
  getMessaging: vi.fn(() => ({})),
  getToken: (...args: unknown[]) => getToken(...(args as [])),
  onMessage: (...args: unknown[]) => onMessage(...(args as [])),
}));

import FirebaseMessagingInitializer from '@/components/layouts/FirebaseMessagingInitializer';
import { clearProfileConfirmation, markProfileConfirmed } from '@/lib/supabase/auth-store-profile-confirmation';

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  sentAuthorization.length = 0;
  auth = { user: null, userProfile: null };
  clearProfileConfirmation();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_ENABLE_FIREBASE_MESSAGING', 'true');
  vi.stubEnv('NEXT_PUBLIC_FIREBASE_API_KEY', 'k');
  vi.stubEnv('NEXT_PUBLIC_FIREBASE_PROJECT_ID', 'p');
  vi.stubEnv('NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID', 's');
  vi.stubEnv('NEXT_PUBLIC_FIREBASE_APP_ID', 'a');
  vi.stubGlobal('Notification', { requestPermission });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register } });
  // jsdom 에는 requestIdleCallback 이 없어 2초 타이머 경로를 탄다.
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('FirebaseMessagingInitializer — 필수 약관 동의(D12)', () => {
  it('로그인하지 않았으면 알림 권한을 묻지 않고 토큰을 등록하지 않는다', async () => {
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(onAuthStateChange).not.toHaveBeenCalled();
  });

  it('로그인했지만 프로필이 없으면(동의 전) 알림 권한 요청과 register-push-token 이 0번이다', async () => {
    auth = { user: { id: 'user-1' }, userProfile: null };
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(onAuthStateChange).not.toHaveBeenCalled();
  });

  it('다른 사용자의 프로필이 남아 있으면 등록하지 않는다', async () => {
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-2' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  // 개발 환경 가짜 프로필이나 실패한 재로드 뒤 남은 프로필처럼, API 가 확인하지 않은 프로필은 동의 증거가 아니다.
  it('같은 id 의 프로필이라도 API 확인 기록이 없으면 아무것도 시작하지 않는다', async () => {
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(register).not.toHaveBeenCalled();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('프로필이 로드되면 권한을 묻고 토큰을 등록한다', async () => {
    auth = { user: { id: 'user-1' }, userProfile: null };
    const view = render(<FirebaseMessagingInitializer />);
    await settle();
    expect(invoke).not.toHaveBeenCalled();

    // 저장소는 프로필을 넣기 전에 확인 기록을 남긴다.
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    view.rerender(<FirebaseMessagingInitializer />);
    await settle();

    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('register-push-token', {
      body: { platform: 'web', token: 'fcm-token' },
      headers: { Authorization: 'Bearer token-user-1' },
    });
  });

  it('확인한 세션의 토큰으로 등록한다: 확인 뒤 다른 탭이 회원을 바꿔도 바뀐 회원으로 등록하지 않는다', async () => {
    // 첫 읽기(확인)는 user-1, 그 뒤 저장된 세션은 다른 회원 user-2 로 바뀐다.
    getSession.mockResolvedValueOnce(sessionOf('user-1')).mockResolvedValue(sessionOf('user-2'));
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(sentAuthorization).toEqual(['Bearer token-user-1']);
  });

  it('세션의 사용자가 프로필과 다르면 등록하지 않는다', async () => {
    getSession.mockResolvedValueOnce(sessionOf('user-2'));
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(invoke).not.toHaveBeenCalled();
    expect(onAuthStateChange).not.toHaveBeenCalled();
  });

  it('운영 빌드가 아니면 프로필이 있어도 시작하지 않는다', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(register).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('기능 플래그가 false 이면 프로필이 있어도 시작하지 않는다', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_FIREBASE_MESSAGING', 'false');
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(register).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
});
