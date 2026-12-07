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
type InvokeOptions = { body: unknown; headers?: Record<string, string>; signal?: AbortSignal };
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

vi.mock('@/lib/supabase/auth-store-profile-confirmation', async (importOriginal) =>
  (await import('../../helpers/profile-confirmation-watches')).withWatchCounting(await importOriginal()));

import FirebaseMessagingInitializer from '@/components/layouts/FirebaseMessagingInitializer';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  markProfileConfirmed,
} from '@/lib/supabase/auth-store-profile-confirmation';
import { activeWatches } from '../../helpers/profile-confirmation-watches';

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  // clearAllMocks 는 앞 시험이 바꾼 구현(mockResolvedValue 등)을 되돌리지 않는다. 기본 구현으로 되돌린다.
  getSession.mockReset().mockImplementation(async () => sessionOf('user-1'));
  getToken.mockReset().mockImplementation(async () => 'fcm-token');
  register.mockReset().mockImplementation(async () => ({}));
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
      signal: expect.any(AbortSignal),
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

  it('세션의 사용자가 프로필과 다르면 등록하지 않고 확인 기록을 지운다', async () => {
    getSession.mockResolvedValueOnce(sessionOf('user-2'));
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(invoke).not.toHaveBeenCalled();
    expect(onAuthStateChange).not.toHaveBeenCalled();
    expect(getConfirmedProfileUserId()).toBeNull();
  });

  it('세션을 읽는 사이 언마운트되면(세션 읽기가 끝나지 않아도) 등록하지 않고 감시를 남기지 않는다', async () => {
    getSession.mockImplementationOnce(() => new Promise(() => {}));
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    const view = render(<FirebaseMessagingInitializer />);
    await settle();
    expect(getSession).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(activeWatches.count).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
  });

  // 재로드가 403·503 이면 저장소 상태는 그대로이고 확인 기록만 지워진다(useAuth 값은 바뀌지 않는다).
  it('등록을 시작한 뒤 권한을 묻기 전에 확인 기록이 지워지면 권한을 묻지 않고 등록하지 않는다', async () => {
    let finishRegister: (value: object) => void = () => {};
    register.mockImplementationOnce(() => new Promise<object>((resolve) => { finishRegister = resolve; }));
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(register).toHaveBeenCalledTimes(1);

    act(() => { clearProfileConfirmation('user-1'); });
    await act(async () => { finishRegister({}); });
    await settle();

    expect(requestPermission).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('FCM 토큰을 기다리는 사이 확인 기록이 지워지면 register-push-token 을 부르지 않는다', async () => {
    let finishToken: (token: string) => void = () => {};
    getToken.mockImplementationOnce(() => new Promise<string>((resolve) => { finishToken = resolve; }));
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(getToken).toHaveBeenCalledTimes(1);

    act(() => { clearProfileConfirmation('user-1'); });
    await act(async () => { finishToken('fcm-token'); });
    await settle();

    expect(invoke).not.toHaveBeenCalled();
  });

  it('확인 기록이 계속 있으면 확인한 세션의 토큰으로 한 번 등록한다', async () => {
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    await settle();
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('register-push-token', {
      body: { platform: 'web', token: 'fcm-token' },
      headers: { Authorization: 'Bearer token-user-1' },
      signal: expect.any(AbortSignal),
    });
  });

  it('지워졌던 확인 기록이 성공한 재로드로 다시 남으면 다시 시작해 등록한다', async () => {
    let finishRegister: (value: object) => void = () => {};
    register.mockImplementationOnce(() => new Promise<object>((resolve) => { finishRegister = resolve; }));
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    act(() => { clearProfileConfirmation('user-1'); });
    await act(async () => { finishRegister({}); });
    await settle();
    expect(invoke).not.toHaveBeenCalled();

    act(() => { markProfileConfirmed('user-1'); });
    await settle();
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(sentAuthorization).toEqual(['Bearer token-user-1']);
  });

  // SDK 는 실제 전송 전에 세션을 await 한다(supabase-js lib/fetch.ts). 그 틈에 기록이 지워지면
  // 이미 부른 invoke 도 신호로만 멈출 수 있다. 아래 mock 은 틈을 둔 뒤 신호가 중단되지 않았을 때만 보낸다.
  describe('register-push-token 전송 틈(SDK 의 세션 await)', () => {
    const sent: InvokeOptions[] = [];
    let openGap: () => void = () => {};
    const sdkLikeInvoke = async (_name: string, options: InvokeOptions) => {
      await new Promise<void>((resolve) => { openGap = resolve; });
      if (options.signal?.aborted) {
        // functions-js 는 fetch 의 AbortError 를 던지지 않고 error 로 돌려준다.
        return { data: null, error: new Error('FunctionsFetchError: aborted') };
      }
      sent.push(options);
      return { data: null, error: null };
    };

    beforeEach(() => {
      sent.length = 0;
      openGap = () => {};
    });

    async function renderUntilInvoke() {
      markProfileConfirmed('user-1');
      auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
      const view = render(<FirebaseMessagingInitializer />);
      await settle();
      expect(invoke).toHaveBeenCalledTimes(1);
      return view;
    }

    it('invoke 에 중단 신호를 넘긴다', async () => {
      await renderUntilInvoke();
      const options = invoke.mock.calls[0][1] as InvokeOptions;
      expect(options.signal).toBeInstanceOf(AbortSignal);
      expect(options.signal?.aborted).toBe(false);
    });

    it('틈에서 확인 기록이 지워지면(재로드 403·503) 아무것도 보내지 않고 경고도 남기지 않는다', async () => {
      invoke.mockImplementationOnce(sdkLikeInvoke);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await renderUntilInvoke();

      act(() => { clearProfileConfirmation('user-1'); });
      await act(async () => { openGap(); });
      await settle();

      expect(sent).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
      expect(onMessage).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('틈에서 언마운트되면 아무것도 보내지 않는다', async () => {
      invoke.mockImplementationOnce(sdkLikeInvoke);
      const view = await renderUntilInvoke();

      view.unmount();
      await act(async () => { openGap(); });
      await settle();

      expect(sent).toEqual([]);
      expect(onMessage).not.toHaveBeenCalled();
    });

    it('중단된 등록이 예외로 끝나도 경고를 남기지 않고 onMessage 를 시작하지 않는다', async () => {
      invoke.mockImplementationOnce(async (_name: string, options: InvokeOptions) => {
        await new Promise<void>((resolve) => { openGap = resolve; });
        if (options.signal?.aborted) throw new DOMException('aborted', 'AbortError');
        return { data: null, error: null };
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await renderUntilInvoke();

      act(() => { clearProfileConfirmation('user-1'); });
      await act(async () => { openGap(); });
      await settle();

      expect(warn).not.toHaveBeenCalled();
      expect(onMessage).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    // SDK 의 세션 await 는 신호로 끝나지 않는다. 등록이 그 답을 기다리면 정리 뒤에도 끝나지 않는다(F-A).
    it('끝나지 않는 등록도 효과를 정리하면 답을 기다리지 않고 끝난다. 경고도 onMessage 도 없다', async () => {
      let idle: (() => unknown) | null = null;
      vi.stubGlobal('requestIdleCallback', (callback: () => unknown) => { idle = callback; return 1; });
      invoke.mockImplementationOnce(() => new Promise(() => {}));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      markProfileConfirmed('user-1');
      auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
      const view = render(<FirebaseMessagingInitializer />);
      expect(idle).not.toBeNull();
      let finished = false;
      void Promise.resolve(idle!()).then(() => { finished = true; });
      await settle();
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(finished).toBe(false);

      view.unmount();
      await settle();
      expect(finished).toBe(true);
      expect(warn).not.toHaveBeenCalled();
      expect(onMessage).not.toHaveBeenCalled();
      expect(activeWatches.count).toBe(0);
      warn.mockRestore();
    });

    it('기록이 계속 있으면 확인한 세션의 토큰으로 한 번 보낸다', async () => {
      invoke.mockImplementationOnce(sdkLikeInvoke);
      await renderUntilInvoke();
      await act(async () => { openGap(); });
      await settle();

      expect(sent).toHaveLength(1);
      expect(sent[0].headers).toEqual({ Authorization: 'Bearer token-user-1' });
      expect(onMessage).toHaveBeenCalledTimes(1);
      // 등록 요청의 감시는 끝났다. 남은 것은 효과 수준의 감시 하나다.
      expect(activeWatches.count).toBe(1);
    });
  });

  // 권한 창은 오래 열려 있을 수 있다. 기기 토큰이 없으면 getToken 이 Firebase 에 토큰 등록 요청을 보낸다.
  describe('알림 권한 응답 뒤', () => {
    let answerPermission: (value: string) => void = () => {};

    beforeEach(() => {
      requestPermission.mockImplementationOnce(
        () => new Promise<string>((resolve) => { answerPermission = resolve; }),
      );
    });

    async function renderUntilPermission() {
      markProfileConfirmed('user-1');
      auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
      const view = render(<FirebaseMessagingInitializer />);
      await settle();
      expect(requestPermission).toHaveBeenCalledTimes(1);
      return view;
    }

    it('권한을 기다리는 사이 확인 기록이 지워지면 허용돼도 getToken 을 부르지 않는다', async () => {
      await renderUntilPermission();
      act(() => { clearProfileConfirmation('user-1'); });
      await act(async () => { answerPermission('granted'); });
      await settle();
      expect(getToken).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    });

    it('권한을 기다리는 사이 언마운트되면 허용돼도 getToken 을 부르지 않는다', async () => {
      const view = await renderUntilPermission();
      view.unmount();
      await act(async () => { answerPermission('granted'); });
      await settle();
      expect(getToken).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    });
  });

  it('권한 창이 열린 사이 확인 기록이 지워지면 허용돼도 getToken 을 부르지 않는다(다시 그리기 전)', async () => {
    // 기록을 act 밖, 권한 응답 직전에 지운다. 효과 정리(cancelled)보다 권한 다음 줄이 먼저 돌므로
    // 중단 신호·기록 확인이 막아야 통과한다.
    requestPermission.mockImplementationOnce(async () => {
      clearProfileConfirmation('user-1');
      return 'granted';
    });
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(requestPermission).toHaveBeenCalledTimes(1);
    await settle();

    expect(getToken).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('FCM 토큰을 기다리는 사이 확인 기록이 지워지면 세션을 읽지 않고 등록하지 않는다', async () => {
    // 기록을 act 밖, getToken 이 끝나기 직전에 지운다. 다시 그리기(효과 정리 → cancelled)가 오기 전에
    // getToken 다음 줄이 돌므로, cancelled 가 아니라 기록 확인이 막아야 통과한다.
    getToken.mockImplementationOnce(async () => {
      clearProfileConfirmation('user-1');
      return 'fcm-token';
    });
    markProfileConfirmed('user-1');
    auth = { user: { id: 'user-1' }, userProfile: { id: 'user-1' } };
    render(<FirebaseMessagingInitializer />);
    await settle();
    expect(getToken).toHaveBeenCalledTimes(1);
    await settle();

    expect(getSession).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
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
