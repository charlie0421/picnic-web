/**
 * PICNIC-3353 브라우저의 403 REQUIRED_AGREEMENT 처리.
 *
 * 회원 API 가 동의 전 요청을 403 으로 거절하면 브라우저는 현재 화면을 returnTo 로 동의 화면에 간다.
 * 쓰기를 다시 보내지 않는다. 면제 화면(약관·로그인·동의 화면)에서는 이동하지 않는다.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getState = vi.fn();
vi.mock('@/lib/supabase/auth-store', () => ({
  AuthStore: { getInstance: () => ({ getState }) },
}));

import {
  hasLoadedMemberProfile,
  isRequiredAgreementResponse,
  isRequiredAgreementResult,
  redirectToRequiredAgreement,
  REQUIRED_AGREEMENT_CODE,
  REQUIRED_AGREEMENT_UNAVAILABLE_CODE,
  RequiredAgreementRedirect,
} from '@/lib/required-agreement/handle-required-agreement';

function fakeWindow(pathname: string, search = '', htmlLang = '') {
  const assign = vi.fn();
  const win = {
    location: { pathname, search, assign },
    document: { documentElement: { lang: htmlLang } },
  } as unknown as Window;
  return { win, assign };
}

describe('isRequiredAgreementResponse', () => {
  it('403 이고 code 가 REQUIRED_AGREEMENT 일 때만 true 다', () => {
    expect(isRequiredAgreementResponse(403, { success: false, error: 'x', code: 'REQUIRED_AGREEMENT' })).toBe(true);
    expect(isRequiredAgreementResponse(401, { code: 'REQUIRED_AGREEMENT' })).toBe(false);
    expect(isRequiredAgreementResponse(503, { code: 'REQUIRED_AGREEMENT' })).toBe(false);
    expect(isRequiredAgreementResponse(403, { code: 'ACCOUNT_INACTIVE' })).toBe(false);
    expect(isRequiredAgreementResponse(403, { code: 'REQUIRED_AGREEMENT_UNAVAILABLE' })).toBe(false);
    expect(isRequiredAgreementResponse(403, { error: 'REQUIRED_AGREEMENT' })).toBe(false);
    expect(isRequiredAgreementResponse(403, null)).toBe(false);
    expect(isRequiredAgreementResponse(403, 'REQUIRED_AGREEMENT')).toBe(false);
    expect(isRequiredAgreementResponse(403, ['REQUIRED_AGREEMENT'])).toBe(false);
  });

  it('코드 상수는 서버 계약과 같다', () => {
    expect(REQUIRED_AGREEMENT_CODE).toBe('REQUIRED_AGREEMENT');
    expect(REQUIRED_AGREEMENT_UNAVAILABLE_CODE).toBe('REQUIRED_AGREEMENT_UNAVAILABLE');
  });
});

describe('isRequiredAgreementResult', () => {
  it('서버 액션 결과의 code 가 REQUIRED_AGREEMENT 일 때만 true 다', () => {
    expect(isRequiredAgreementResult({ error: 'x', code: 'REQUIRED_AGREEMENT' })).toBe(true);
    expect(isRequiredAgreementResult({ error: 'x', code: 'REQUIRED_AGREEMENT_UNAVAILABLE' })).toBe(false);
    expect(isRequiredAgreementResult({ error: null })).toBe(false);
    expect(isRequiredAgreementResult(null)).toBe(false);
    expect(isRequiredAgreementResult({ paymentId: 'p' })).toBe(false);
  });
});

describe('redirectToRequiredAgreement', () => {
  it('현재 경로와 쿼리를 returnTo 로 동의 화면에 간다', () => {
    const { win, assign } = fakeWindow('/ko/vote/12', '?tab=a');
    redirectToRequiredAgreement(win);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/ko/required-agreement?returnTo=%2Fko%2Fvote%2F12%3Ftab%3Da');
  });

  it('언어 홈이면 returnTo 를 생략한다', () => {
    const { win, assign } = fakeWindow('/ja');
    redirectToRequiredAgreement(win);
    expect(assign).toHaveBeenCalledWith('/ja/required-agreement');
  });

  it('경로에 언어가 없으면 문서 언어, 그것도 없으면 기본 언어를 쓴다', () => {
    const withHtml = fakeWindow('/ads/shortform/player', '?id=1', 'ko');
    redirectToRequiredAgreement(withHtml.win);
    expect(withHtml.assign).toHaveBeenCalledWith(
      '/ko/required-agreement?returnTo=%2Fads%2Fshortform%2Fplayer%3Fid%3D1',
    );

    const bare = fakeWindow('/ads/shortform/player', '', 'xx');
    redirectToRequiredAgreement(bare.win);
    expect(bare.assign).toHaveBeenCalledWith(
      '/en/required-agreement?returnTo=%2Fads%2Fshortform%2Fplayer',
    );
  });

  it.each([
    '/ko/required-agreement',
    '/ko/terms',
    '/ko/terms/star-candy-refunds',
    '/ko/privacy',
    '/ko/login',
    '/auth/callback',
  ])('면제 화면 %s 에서는 이동하지 않는다', (pathname) => {
    const { win, assign } = fakeWindow(pathname, '?returnTo=%2Fko%2Fmypage');
    redirectToRequiredAgreement(win);
    expect(assign).not.toHaveBeenCalled();
  });

  it('같은 화면에서 이어서 불려도 한 번만 이동한다', () => {
    const { win, assign } = fakeWindow('/ko/mypage');
    redirectToRequiredAgreement(win);
    redirectToRequiredAgreement(win);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it('창이 없으면 아무것도 하지 않는다', () => {
    expect(() => redirectToRequiredAgreement(undefined as unknown as Window)).not.toThrow();
  });
});

describe('RequiredAgreementRedirect', () => {
  it('호출부가 오류 화면 없이 멈추도록 구분 가능한 오류다', () => {
    const error = new RequiredAgreementRedirect();
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('RequiredAgreementRedirect');
    expect(error.message).toBe(REQUIRED_AGREEMENT_CODE);
  });
});

describe('hasLoadedMemberProfile', () => {
  // 본문을 블록으로 둔다. 화살표가 mock 을 돌려주면 vitest 가 그것을 정리 함수로 부른다.
  beforeEach(() => {
    getState.mockReset();
  });

  it('같은 사용자의 프로필이 로드됐을 때만 true 다', async () => {
    getState.mockReturnValue({ userProfile: { id: 'user-1' } });
    await expect(hasLoadedMemberProfile('user-1')).resolves.toBe(true);
    await expect(hasLoadedMemberProfile('user-2')).resolves.toBe(false);
    await expect(hasLoadedMemberProfile(null)).resolves.toBe(false);

    getState.mockReturnValue({ userProfile: null });
    await expect(hasLoadedMemberProfile('user-1')).resolves.toBe(false);
  });

  it('상태를 읽지 못하면 false 다', async () => {
    getState.mockImplementation(() => { throw new Error('boom'); });
    await expect(hasLoadedMemberProfile('user-1')).resolves.toBe(false);
  });
});
