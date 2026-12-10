/**
 * PICNIC-3353 D12: 필수 약관 동의 전에는 언어를 바꿔도 user_profiles.language 를 쓰지 않는다.
 * 조건은 현재 로그인 회원의 프로필이 로드됐는지다. 언어 쿠키·화면 이동은 그대로 한다.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const getUser = vi.fn();
// 쓰기는 확인한 회원의 세션 토큰으로 고정한다(lib/supabase/member-request.ts).
const sessionOf = (id: string) => ({ data: { session: { user: { id }, access_token: `token-${id}` } } });
const getSession = vi.fn();
// postgrest-js 처럼 eq 뒤에 abortSignal·setHeader 를 붙일 수 있고, 어느 단계에서든 await 할 수 있다.
type UpdateResult = { error: unknown };
const updateBuilder: Record<string, any> = {
  abortSignal: vi.fn((_signal: AbortSignal) => updateBuilder),
  setHeader: vi.fn((_name: string, _value: string) => updateBuilder),
  then: (done: (value: UpdateResult) => unknown, fail?: (reason: unknown) => unknown) =>
    Promise.resolve<UpdateResult>({ error: null }).then(done, fail),
};
const eq = vi.fn((_column: string, _value: string) => updateBuilder);
const update = vi.fn((_values: Record<string, string>) => ({ eq }));
const from = vi.fn(() => ({ update }));
const getState = vi.fn();
const mockReplace = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: mockReplace, refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/ko/vote',
}));
vi.mock('@/stores/languageStore', () => ({
  useLanguageStore: () => ({
    currentLanguage: 'ko',
    setLanguage: vi.fn(),
    translations: {},
    loadTranslations: vi.fn(async () => undefined),
    t: (key: string) => key,
  }),
}));
vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({ auth: { getUser, getSession }, from }),
}));
vi.mock('@/lib/supabase/auth-store-profile-confirmation', async (importOriginal) =>
  (await import('../helpers/profile-confirmation-watches')).withWatchCounting(await importOriginal()));
vi.mock('@/lib/supabase/auth-store', () => ({
  AuthStore: { getInstance: () => ({ getState }) },
}));

import { useLocaleRouter } from '@/hooks/useLocaleRouter';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  markProfileConfirmed,
} from '@/lib/supabase/auth-store-profile-confirmation';
import { activeWatches } from '../helpers/profile-confirmation-watches';
import { MEMBER_REQUEST_DEADLINE_MS } from '@/lib/supabase/member-request';

beforeEach(() => {
  vi.clearAllMocks();
  clearProfileConfirmation();
  getUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });
  getSession.mockReset().mockImplementation(async () => sessionOf('user-1'));
});

describe('useLocaleRouter.changeLocale — 필수 약관 동의(D12)', () => {
  it('프로필이 없으면(동의 전) user_profiles 갱신이 0번이고 화면은 바꾼다', async () => {
    getState.mockReturnValue({ userProfile: null });
    const { result } = renderHook(() => useLocaleRouter());
    await act(async () => { await result.current.changeLocale('ja'); });
    expect(from).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(document.cookie).toContain('locale=ja');
  });

  it('다른 사용자의 프로필이면 갱신하지 않는다', async () => {
    getState.mockReturnValue({ userProfile: { id: 'user-2' } });
    const { result } = renderHook(() => useLocaleRouter());
    await act(async () => { await result.current.changeLocale('ja'); });
    expect(update).not.toHaveBeenCalled();
  });

  it('현재 회원의 프로필이 로드됐으면 언어를 쓴다', async () => {
    getState.mockReturnValue({ userProfile: { id: 'user-1' } });
    // 프로필이 /api/user/profile 성공 응답에서 왔다는 기록
    markProfileConfirmed('user-1');
    const { result } = renderHook(() => useLocaleRouter());
    await act(async () => { await result.current.changeLocale('zh-cn'); });
    expect(from).toHaveBeenCalledWith('user_profiles');
    expect(update).toHaveBeenCalledWith({ language: 'zh' });
    expect(eq).toHaveBeenCalledWith('id', 'user-1');
    expect(updateBuilder.abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(updateBuilder.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer token-user-1');
    expect(activeWatches.count).toBe(0);
  });

  it('세션이 다른 사용자면 쓰지 않고 확인 기록을 지운다. 화면은 바꾼다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getState.mockReturnValue({ userProfile: { id: 'user-1' } });
    markProfileConfirmed('user-1');
    getSession.mockImplementation(async () => sessionOf('user-2'));
    const { result } = renderHook(() => useLocaleRouter());
    await act(async () => { await result.current.changeLocale('ja'); });
    expect(from).not.toHaveBeenCalled();
    expect(getConfirmedProfileUserId()).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    expect(activeWatches.count).toBe(0);
    expect(document.cookie).toContain('locale=ja');
    warn.mockRestore();
  });

  it('세션 읽기가 끝나지 않아도 상한이 지나면 감시를 놓는다(m1)', async () => {
    vi.useFakeTimers();
    try {
      getState.mockReturnValue({ userProfile: { id: 'user-1' } });
      markProfileConfirmed('user-1');
      getSession.mockImplementation(() => new Promise(() => {}));
      const { result } = renderHook(() => useLocaleRouter());
      void result.current.changeLocale('ja');
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(activeWatches.count).toBe(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(MEMBER_REQUEST_DEADLINE_MS); });
      expect(activeWatches.count).toBe(0);
      expect(from).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  // SDK 의 세션 await 는 신호로 끝나지 않는다. 그 답을 기다리면 쿠키 뒤의 번역·이동이 멈춘다(F-A).
  it.each([
    ['세션 읽기가', () => { getSession.mockImplementation(() => new Promise(() => {})); }],
    ['user_profiles 쓰기가', () => {
      update.mockImplementationOnce(() => {
        const hung: Record<string, any> = {
          abortSignal: () => hung,
          setHeader: () => hung,
          then: () => new Promise(() => {}),
        };
        return { eq: () => hung };
      });
    }],
  ])('%s 끝나지 않아도 상한이 지나면 언어 변경을 마치고 경고를 남기지 않는다', async (_name, hang) => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      getState.mockReturnValue({ userProfile: { id: 'user-1' } });
      markProfileConfirmed('user-1');
      hang();
      const { result } = renderHook(() => useLocaleRouter());
      let finished = false;
      void result.current.changeLocale('ja').then(() => { finished = true; });
      await act(async () => { await vi.advanceTimersByTimeAsync(MEMBER_REQUEST_DEADLINE_MS - 1); });
      expect(finished).toBe(false);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(finished).toBe(true);
      expect(activeWatches.count).toBe(0);
      expect(warn).not.toHaveBeenCalled();
      expect(document.cookie).toContain('locale=ja');
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  // SDK 는 실제 전송 전에 세션을 await 한다(supabase-js lib/fetch.ts). 이 mock 은 그 틈을 둔 뒤
  // abortSignal 로 받은 신호가 중단되지 않았을 때만 "보낸다". 중단되면 postgrest-js 처럼 error 로 돌려준다.
  describe('user_profiles 쓰기 전송 틈(SDK 의 세션 await)', () => {
    const sent: Record<string, string>[] = [];
    let openGap: () => void = () => {};
    let reachedGap: () => void = () => {};

    beforeEach(() => {
      sent.length = 0;
      getState.mockReturnValue({ userProfile: { id: 'user-1' } });
      markProfileConfirmed('user-1');
      update.mockImplementationOnce((values: Record<string, string>) => {
        let signal: AbortSignal | undefined;
        let authorization: string | undefined;
        const builder = {
          abortSignal: (next: AbortSignal) => { signal = next; return builder; },
          setHeader: (name: string, value: string) => { if (name === 'Authorization') authorization = value; return builder; },
          then: (done: (value: UpdateResult) => unknown, fail?: (reason: unknown) => unknown) =>
            (async (): Promise<UpdateResult> => {
              reachedGap();
              await new Promise<void>((resolve) => { openGap = resolve; });
              if (signal?.aborted) return { error: { message: 'AbortError: aborted', code: '' } };
              sent.push({ ...values, authorization: authorization ?? '' });
              return { error: null };
            })().then(done, fail),
        };
        return { eq: () => builder };
      });
    });

    async function startChange() {
      const reached = new Promise<void>((resolve) => { reachedGap = resolve; });
      const { result } = renderHook(() => useLocaleRouter());
      let done: Promise<void> = Promise.resolve();
      await act(async () => {
        done = Promise.resolve(result.current.changeLocale('ja'));
        await reached;
      });
      // async 함수가 Promise 를 그대로 돌려주면 그 완료를 기다리므로 감싸서 돌려준다.
      return { done };
    }

    it('틈에서 확인 기록이 지워지면 쓰지 않고 경고도 남기지 않는다. 쿠키는 그대로 바꾼다', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { done } = await startChange();

      clearProfileConfirmation('user-1');
      await act(async () => { openGap(); await done; });

      expect(sent).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(document.cookie).toContain('locale=ja');
      warn.mockRestore();
      error.mockRestore();
    });

    it('기록이 계속 있으면 한 번 쓴다', async () => {
      const { done } = await startChange();
      await act(async () => { openGap(); await done; });
      expect(sent).toEqual([{ language: 'ja', authorization: 'Bearer token-user-1' }]);
    });
  });
});
