import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';

const setCurrentLang = vi.fn();
const setLanguageReady = vi.fn();
const getUser = vi.fn<() => Promise<{ data: { user: { id: string } | null } }>>(async () => ({ data: { user: null } }));
// 쓰기는 확인한 회원의 세션 토큰으로 고정한다(lib/supabase/member-request.ts).
const getSession = vi.fn();
const sessionOf = (id: string) => ({ data: { session: { user: { id }, access_token: `token-${id}` } } });
// postgrest-js 처럼 eq 뒤에 abortSignal·setHeader 를 붙일 수 있고, 어느 단계에서든 await 할 수 있다.
type UpdateResult = { error: unknown };
const pinnedAuthorization: string[] = [];
const resolvedUpdate = () => {
  const builder: Record<string, any> = {
    abortSignal: vi.fn((_signal: AbortSignal) => builder),
    setHeader: vi.fn((name: string, value: string) => { if (name === 'Authorization') pinnedAuthorization.push(value); return builder; }),
    then: (done: (value: UpdateResult) => unknown, fail?: (reason: unknown) => unknown) =>
      Promise.resolve<UpdateResult>({ error: null }).then(done, fail),
  };
  return { eq: vi.fn((_column: string, _value: string) => builder) };
};
const updateProfile = vi.fn((_values: Record<string, string>) => resolvedUpdate());
const fromTable = vi.fn(() => ({ update: updateProfile }));
let globalLoading = false;
let translationLoading = false;
let currentLanguage = 'en';
vi.mock('@/contexts/GlobalLoadingContext', () => ({ useGlobalLoading: () => ({ isLoading: globalLoading }) }));
vi.mock('@/lib/sentry/replay/signals', () => ({ replaySignals: { setLanguageReady: (...args: unknown[]) => setLanguageReady(...args) } }));

vi.mock('next/navigation', () => ({ usePathname: () => '/en/vote' }));
vi.mock('@/stores/languageStore', () => ({
  useLanguageStore: () => ({
    isHydrated: true,
    currentLanguage,
    setHydrated: vi.fn(),
    syncLanguageWithPath: vi.fn(),
    loadTranslations: vi.fn(),
    isTranslationLoaded: { en: true, ja: true },
    translations: { en: { key: 'value' }, ja: { key: 'value' } },
    isLoading: translationLoading,
    setCurrentLang,
  }),
}));
vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({ auth: { getUser, getSession }, from: fromTable }),
}));
// PICNIC-3353 D12: 프로필 언어 쓰기는 회원 프로필이 로드됐을 때(동의한 회원)만 한다.
// 기본값은 기존 시나리오의 사용자(synthetic-user)가 동의해 프로필이 로드된 상태다.
let loadedProfile: { id: string } | null = { id: 'synthetic-user' };
// 프로필 요청은 보통 idle 콜백 시점에 아직 진행 중이다. 인증 저장소의 로드 함수는 진행 중인 요청을 재사용한다.
// 기본값은 이미 로드된 상태를 그대로 돌려준다.
const loadUserProfile = vi.fn(async (_userId: string): Promise<{ id: string } | null> => loadedProfile);
vi.mock('@/lib/supabase/auth-store', () => ({
  AuthStore: {
    getInstance: () => ({
      getState: () => ({ userProfile: loadedProfile }),
      loadUserProfile: (userId: string) => loadUserProfile(userId),
    }),
  },
}));

vi.mock('@/lib/supabase/auth-store-profile-confirmation', async (importOriginal) =>
  (await import('../../helpers/profile-confirmation-watches')).withWatchCounting(await importOriginal()));

import { LanguageSyncProvider } from '@/components/providers/LanguageSyncProvider';
import { activeWatches } from '../../helpers/profile-confirmation-watches';
import { MEMBER_REQUEST_DEADLINE_MS } from '@/lib/supabase/member-request';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  markProfileConfirmed,
} from '@/lib/supabase/auth-store-profile-confirmation';

const clearLocaleCookie = () => {
  document.cookie = 'locale=; path=/; max-age=0';
};

const renderAndSettle = async () => {
  render(<LanguageSyncProvider initialLanguage="en">child</LanguageSyncProvider>);
  // 기기 언어 감지는 idle 콜백(jsdom 에서는 600ms 타이머)에서 실행된다
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
};

/**
 * 기기 언어 감지는 저장된 언어가 없는 첫 방문에만 한다.
 * 저장값이 기본 언어(en)일 때도 감지하면, 영어를 고른 사용자의 쿠키가 방문마다 기기 언어로 되돌아간다.
 * middleware 는 locale 쿠키로 접두어 없는 주소의 언어를 정하므로(lib/i18n/locale-routing.ts) 그 선택이 무시된다.
 */
describe('LanguageSyncProvider — 기기 언어 감지', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    globalLoading = false; translationLoading = false; currentLanguage='en';
    clearLocaleCookie();
    vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('ko-KR');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearLocaleCookie();
  });

  it('저장된 언어가 없으면 기기 언어를 쿠키에 쓴다', async () => {
    await renderAndSettle();
    expect(document.cookie).toContain('locale=ko');
    expect(setCurrentLang).toHaveBeenCalledWith('ko');
  });

  it('영어(기본 언어)를 저장해 둔 사용자의 쿠키를 기기 언어로 덮어쓰지 않는다', async () => {
    document.cookie = 'locale=en; path=/';
    await renderAndSettle();
    expect(document.cookie).toContain('locale=en');
    expect(setCurrentLang).not.toHaveBeenCalledWith('ko');
  });

  it('다른 언어를 저장해 둔 사용자의 쿠키도 그대로 둔다', async () => {
    document.cookie = 'locale=ja; path=/';
    await renderAndSettle();
    expect(document.cookie).toContain('locale=ja');
    expect(setCurrentLang).not.toHaveBeenCalled();
  });
});

describe('Replay language readiness', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); globalLoading=false; translationLoading=false; currentLanguage='en'; document.cookie='locale=en; path=/'; });
  afterEach(() => { vi.useRealTimers(); clearLocaleCookie(); });
  it('waits for the idle language decision even when translations are cached', async () => {
    render(<LanguageSyncProvider initialLanguage="en">child</LanguageSyncProvider>);
    expect(setLanguageReady).toHaveBeenLastCalledWith(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(setLanguageReady).toHaveBeenLastCalledWith(true);
  });
  it('waits for translation and global overlay removal, then invalidates readiness on unmount', async () => {
    translationLoading=true; globalLoading=true;
    const view=render(<LanguageSyncProvider initialLanguage="en">first</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(setLanguageReady).not.toHaveBeenCalledWith(true);
    translationLoading=false;
    view.rerender(<LanguageSyncProvider initialLanguage="en">second</LanguageSyncProvider>);
    expect(setLanguageReady).not.toHaveBeenCalledWith(true);
    globalLoading=false;
    view.rerender(<LanguageSyncProvider initialLanguage="en">third</LanguageSyncProvider>);
    expect(setLanguageReady).toHaveBeenLastCalledWith(true);
    view.unmount(); expect(setLanguageReady).toHaveBeenLastCalledWith(false);
  });
});

it('cancels an obsolete idle decision after hydration changes the current language', async () => {
  vi.useFakeTimers(); vi.clearAllMocks(); clearLocaleCookie(); currentLanguage='en';
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('en-US');
  const view=render(<LanguageSyncProvider initialLanguage="ko">first</LanguageSyncProvider>);
  currentLanguage='ko';
  view.rerender(<LanguageSyncProvider initialLanguage="ko">second</LanguageSyncProvider>);
  await act(async () => { await vi.advanceTimersByTimeAsync(600); });
  expect(setCurrentLang).toHaveBeenCalledTimes(1); expect(setCurrentLang).toHaveBeenCalledWith('en');
  view.unmount(); vi.useRealTimers(); vi.restoreAllMocks(); clearLocaleCookie();
});

describe('first-visit preference persistence and idle cleanup', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); clearLocaleCookie(); globalLoading=false; translationLoading=false; currentLanguage='en'; getUser.mockResolvedValue({data:{user:null}}); loadedProfile={id:'synthetic-user'}; clearProfileConfirmation(); pinnedAuthorization.length=0; getSession.mockReset().mockImplementation(async () => sessionOf('synthetic-user')); });
  it('does not write user_profiles.language before the member profile is loaded (PICNIC-3353 D12)', async () => {
    vi.spyOn(window.navigator,'language','get').mockReturnValue('ko-KR');
    getUser.mockResolvedValue({data:{user:{id:'synthetic-user'}}});
    loadedProfile=null;
    const view=render(<LanguageSyncProvider initialLanguage="ko">first</LanguageSyncProvider>);
    currentLanguage='ko'; view.rerender(<LanguageSyncProvider initialLanguage="ko">second</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(document.cookie).toContain('locale=ko');
    expect(fromTable).not.toHaveBeenCalled(); expect(updateProfile).not.toHaveBeenCalled(); view.unmount();
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); clearLocaleCookie(); });
  // PICNIC-3353 F4: 한 번의 스냅숏으로 판정하면 진행 중인 프로필 요청 때문에 쓰기를 건너뛰고,
  // 그 사이 locale 쿠키가 생겨 다시 시도하지 않는다. 프로필 로드를 기다린다.
  it('writes user_profiles.language once after the in-flight profile load resolves for the same user', async () => {
    vi.spyOn(window.navigator,'language','get').mockReturnValue('ko-KR');
    getUser.mockResolvedValue({data:{user:{id:'synthetic-user'}}});
    loadedProfile=null;
    let resolveProfile: (profile: { id: string } | null) => void = () => {};
    loadUserProfile.mockImplementationOnce(() => new Promise(resolve => { resolveProfile = resolve; }));
    const view=render(<LanguageSyncProvider initialLanguage="ko">first</LanguageSyncProvider>);
    currentLanguage='ko'; view.rerender(<LanguageSyncProvider initialLanguage="ko">second</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(updateProfile).not.toHaveBeenCalled();
    // 저장소는 성공 응답이면 확인 기록을 남긴 뒤 로드를 끝낸다.
    await act(async () => { markProfileConfirmed('synthetic-user'); resolveProfile({id:'synthetic-user'}); await vi.advanceTimersByTimeAsync(0); });
    expect(loadUserProfile).toHaveBeenCalledWith('synthetic-user');
    expect(updateProfile).toHaveBeenCalledTimes(1); expect(updateProfile).toHaveBeenCalledWith({language:'ko'});
    view.unmount();
  });
  it('does not write user_profiles.language when the profile load resolves null (member has not agreed)', async () => {
    vi.spyOn(window.navigator,'language','get').mockReturnValue('ko-KR');
    getUser.mockResolvedValue({data:{user:{id:'synthetic-user'}}});
    loadedProfile=null;
    let resolveProfile: (profile: { id: string } | null) => void = () => {};
    loadUserProfile.mockImplementationOnce(() => new Promise(resolve => { resolveProfile = resolve; }));
    const view=render(<LanguageSyncProvider initialLanguage="ko">first</LanguageSyncProvider>);
    currentLanguage='ko'; view.rerender(<LanguageSyncProvider initialLanguage="ko">second</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    await act(async () => { resolveProfile(null); await vi.advanceTimersByTimeAsync(0); });
    expect(fromTable).not.toHaveBeenCalled(); expect(updateProfile).not.toHaveBeenCalled();
    view.unmount();
  });
  // 같은 id 의 프로필이라도 /api/user/profile 성공으로 확인된 것만 동의 증거다(개발 환경 가짜 프로필 제외).
  it('does not write when a cached same-user profile is not confirmed by the profile API', async () => {
    vi.spyOn(window.navigator,'language','get').mockReturnValue('ko-KR');
    getUser.mockResolvedValue({data:{user:{id:'synthetic-user'}}});
    const view=render(<LanguageSyncProvider initialLanguage="ko">first</LanguageSyncProvider>);
    currentLanguage='ko'; view.rerender(<LanguageSyncProvider initialLanguage="ko">second</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(document.cookie).toContain('locale=ko');
    expect(fromTable).not.toHaveBeenCalled(); expect(updateProfile).not.toHaveBeenCalled(); view.unmount();
  });
  it('does not write when the in-flight load resolves a same-user profile without confirmation', async () => {
    vi.spyOn(window.navigator,'language','get').mockReturnValue('ko-KR');
    getUser.mockResolvedValue({data:{user:{id:'synthetic-user'}}});
    loadedProfile=null;
    let resolveProfile: (profile: { id: string } | null) => void = () => {};
    loadUserProfile.mockImplementationOnce(() => new Promise(resolve => { resolveProfile = resolve; }));
    const view=render(<LanguageSyncProvider initialLanguage="ko">first</LanguageSyncProvider>);
    currentLanguage='ko'; view.rerender(<LanguageSyncProvider initialLanguage="ko">second</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    await act(async () => { resolveProfile({id:'synthetic-user'}); await vi.advanceTimersByTimeAsync(0); });
    expect(loadUserProfile).toHaveBeenCalledWith('synthetic-user');
    expect(fromTable).not.toHaveBeenCalled(); expect(updateProfile).not.toHaveBeenCalled(); view.unmount();
  });
  it('does not write when the loaded profile belongs to another user', async () => {
    vi.spyOn(window.navigator,'language','get').mockReturnValue('ko-KR');
    getUser.mockResolvedValue({data:{user:{id:'synthetic-user'}}});
    loadedProfile={id:'other-user'};
    const view=render(<LanguageSyncProvider initialLanguage="ko">first</LanguageSyncProvider>);
    currentLanguage='ko'; view.rerender(<LanguageSyncProvider initialLanguage="ko">second</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(updateProfile).not.toHaveBeenCalled();
    view.unmount();
  });
  it('preserves preference persistence when hydration already selected the device language', async () => {
    vi.spyOn(window.navigator,'language','get').mockReturnValue('ko-KR');
    getUser.mockResolvedValue({data:{user:{id:'synthetic-user'}}});
    markProfileConfirmed('synthetic-user');
    const view=render(<LanguageSyncProvider initialLanguage="ko">first</LanguageSyncProvider>);
    currentLanguage='ko'; view.rerender(<LanguageSyncProvider initialLanguage="ko">second</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(document.cookie).toContain('locale=ko'); expect(setCurrentLang).not.toHaveBeenCalled();
    expect(fromTable).toHaveBeenCalledWith('user_profiles'); expect(updateProfile).toHaveBeenCalledWith({language:'ko'});
    expect(pinnedAuthorization).toEqual(['Bearer token-synthetic-user']); view.unmount();
  });
  it('does not write and clears the confirmation when the session belongs to another user', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(window.navigator,'language','get').mockReturnValue('ko-KR');
    getUser.mockResolvedValue({data:{user:{id:'synthetic-user'}}});
    getSession.mockImplementation(async () => sessionOf('other-user'));
    markProfileConfirmed('synthetic-user');
    const view=render(<LanguageSyncProvider initialLanguage="ko">first</LanguageSyncProvider>);
    currentLanguage='ko'; view.rerender(<LanguageSyncProvider initialLanguage="ko">second</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(document.cookie).toContain('locale=ko');
    expect(fromTable).not.toHaveBeenCalled();
    expect(getConfirmedProfileUserId()).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    view.unmount();
  });
  it('releases the confirmation watch after the deadline when the session read never settles (m1)', async () => {
    vi.spyOn(window.navigator,'language','get').mockReturnValue('ko-KR');
    getUser.mockResolvedValue({data:{user:{id:'synthetic-user'}}});
    getSession.mockImplementation(() => new Promise(() => {}));
    markProfileConfirmed('synthetic-user');
    const view=render(<LanguageSyncProvider initialLanguage="ko">first</LanguageSyncProvider>);
    currentLanguage='ko'; view.rerender(<LanguageSyncProvider initialLanguage="ko">second</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(activeWatches.count).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(MEMBER_REQUEST_DEADLINE_MS); });
    expect(activeWatches.count).toBe(0);
    expect(fromTable).not.toHaveBeenCalled();
    view.unmount();
  });
  // SDK 의 세션 await 는 신호로 끝나지 않는다. 그 답을 기다리면 언어 결정이 끝나지 않는다(F-A).
  it.each([
    ['the session read', () => { getSession.mockImplementation(() => new Promise(() => {})); }],
    ['the user_profiles write', () => {
      updateProfile.mockImplementationOnce(() => {
        const hung: Record<string, any> = { abortSignal: () => hung, setHeader: () => hung, then: () => new Promise(() => {}) };
        return { eq: vi.fn(() => hung) } as any;
      });
    }],
  ])('settles the language decision at the deadline when %s never settles, without a warning', async (_name, hang) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(window.navigator,'language','get').mockReturnValue('ko-KR');
    getUser.mockResolvedValue({data:{user:{id:'synthetic-user'}}});
    markProfileConfirmed('synthetic-user');
    hang();
    const view=render(<LanguageSyncProvider initialLanguage="en">child</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(setLanguageReady).not.toHaveBeenCalledWith(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(MEMBER_REQUEST_DEADLINE_MS); });
    expect(setLanguageReady).toHaveBeenLastCalledWith(true);
    expect(activeWatches.count).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    expect(document.cookie).toContain('locale=ko');
    view.unmount();
  });
  it.each(['en','ko'])('preserves the no-op when %s matches both initial and settled language', async language => {
    currentLanguage=language; vi.spyOn(window.navigator,'language','get').mockReturnValue(language);
    getUser.mockResolvedValue({data:{user:{id:'synthetic-user'}}});
    const view=render(<LanguageSyncProvider initialLanguage={language}>child</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(document.cookie).not.toContain('locale='); expect(setCurrentLang).not.toHaveBeenCalled();
    expect(getUser).not.toHaveBeenCalled(); expect(updateProfile).not.toHaveBeenCalled(); view.unmount();
  });
  it('invalidates readiness when changing between two cached languages', async () => {
    document.cookie='locale=en; path=/';
    const view=render(<LanguageSyncProvider initialLanguage="en">first</LanguageSyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(setLanguageReady).toHaveBeenLastCalledWith(true); setLanguageReady.mockClear();
    currentLanguage='ja'; view.rerender(<LanguageSyncProvider initialLanguage="en">second</LanguageSyncProvider>);
    expect(setLanguageReady.mock.calls.map(args=>args[0])).toEqual([false,true]); view.unmount();
  });
  // SDK 는 실제 전송 전에 세션을 await 한다(supabase-js lib/fetch.ts). 이 mock 은 그 틈을 둔 뒤
  // abortSignal 로 받은 신호가 중단되지 않았을 때만 "보낸다". 중단되면 postgrest-js 처럼 error 로 돌려준다.
  describe('the send gap of the SDK (session await before fetch)', () => {
    const sent: Record<string, string>[] = [];
    let openGap: () => void = () => {};
    let reachedGap = false;

    beforeEach(() => {
      sent.length = 0;
      reachedGap = false;
      vi.spyOn(window.navigator,'language','get').mockReturnValue('ko-KR');
      getUser.mockResolvedValue({data:{user:{id:'synthetic-user'}}});
      markProfileConfirmed('synthetic-user');
      updateProfile.mockImplementationOnce((values: Record<string, string>) => {
        let signal: AbortSignal | undefined;
        let authorization = '';
        const builder = {
          abortSignal: vi.fn((next: AbortSignal) => { signal = next; return builder; }),
          setHeader: vi.fn((name: string, value: string) => { if (name === 'Authorization') authorization = value; return builder; }),
          then: (done: (value: UpdateResult) => unknown, fail?: (reason: unknown) => unknown) =>
            (async (): Promise<UpdateResult> => {
              reachedGap = true;
              await new Promise<void>((resolve) => { openGap = resolve; });
              if (signal?.aborted) return { error: { message: 'AbortError: aborted', code: '' } };
              sent.push({ ...values, authorization });
              return { error: null };
            })().then(done, fail),
        };
        return { eq: vi.fn(() => builder) };
      });
    });

    it('sends nothing and warns nothing when the confirmation is cleared in the gap; the cookie and the settled flag stay', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const view=render(<LanguageSyncProvider initialLanguage="en">child</LanguageSyncProvider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
      expect(reachedGap).toBe(true);
      expect(setLanguageReady).not.toHaveBeenCalledWith(true);

      clearProfileConfirmation('synthetic-user');
      await act(async () => { openGap(); await vi.advanceTimersByTimeAsync(0); });

      expect(sent).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
      expect(document.cookie).toContain('locale=ko');
      expect(setCurrentLang).toHaveBeenCalledWith('ko');
      expect(setLanguageReady).toHaveBeenLastCalledWith(true);
      view.unmount();
    });

    it('sends once on the normal path', async () => {
      const view=render(<LanguageSyncProvider initialLanguage="en">child</LanguageSyncProvider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
      await act(async () => { openGap(); await vi.advanceTimersByTimeAsync(0); });
      expect(sent).toEqual([{language:'ko', authorization:'Bearer token-synthetic-user'}]);
      expect(setLanguageReady).toHaveBeenLastCalledWith(true);
      view.unmount();
    });
  });
  it('ignores cancelled work when requestIdleCallback exists without cancelIdleCallback', async () => {
    const callbacks: Array<() => void>=[];
    vi.stubGlobal('requestIdleCallback',(callback: () => void)=>callbacks.push(callback));
    vi.stubGlobal('cancelIdleCallback',undefined);
    vi.spyOn(window.navigator,'language','get').mockReturnValue('en-US');
    const view=render(<LanguageSyncProvider initialLanguage="ko">first</LanguageSyncProvider>);
    currentLanguage='ko';
    view.rerender(<LanguageSyncProvider initialLanguage="ko">second</LanguageSyncProvider>);
    await act(async () => { for(const callback of callbacks) callback(); });
    expect(setCurrentLang).toHaveBeenCalledTimes(1); expect(setCurrentLang).toHaveBeenCalledWith('en'); view.unmount();
  });
});
