/**
 * PICNIC-3353 D12: 필수 약관 동의 전에는 언어를 바꿔도 user_profiles.language 를 쓰지 않는다.
 * 조건은 현재 로그인 회원의 프로필이 로드됐는지다. 언어 쿠키·화면 이동은 그대로 한다.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const getUser = vi.fn();
const eq = vi.fn(async () => ({ error: null }));
const update = vi.fn(() => ({ eq }));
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
  createBrowserSupabaseClient: () => ({ auth: { getUser }, from }),
}));
vi.mock('@/lib/supabase/auth-store', () => ({
  AuthStore: { getInstance: () => ({ getState }) },
}));

import { useLocaleRouter } from '@/hooks/useLocaleRouter';
import { clearProfileConfirmation, markProfileConfirmed } from '@/lib/supabase/auth-store-profile-confirmation';

beforeEach(() => {
  vi.clearAllMocks();
  clearProfileConfirmation();
  getUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });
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
  });
});
