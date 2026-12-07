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
// 서버 액션 거절 뒤 동의 상태 재확인(redirectIfAgreementRequired)용 브라우저 모듈 모의.
const readBrowserIdentity = vi.fn();
const rpc = vi.fn();
vi.mock('@/lib/required-agreement/browser-identity', () => ({
  readBrowserIdentity: (...args: unknown[]) => readBrowserIdentity(...args),
}));
vi.mock('@/lib/required-agreement/browser-transport', () => ({
  browserAgreementTransport: { rpc: (...args: unknown[]) => rpc(...args) },
}));

import {
  hasLoadedMemberProfile,
  isRequiredAgreementResponse,
  isRequiredAgreementResult,
  redirectIfAgreementRequired,
  redirectToRequiredAgreement,
  REQUIRED_AGREEMENT_CODE,
  REQUIRED_AGREEMENT_UNAVAILABLE_CODE,
  RequiredAgreementRedirect,
} from '@/lib/required-agreement/handle-required-agreement';
import { clearProfileConfirmation, markProfileConfirmed } from '@/lib/supabase/auth-store-profile-confirmation';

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
    // undefined 는 기본값(jsdom 창)으로 바뀌므로 location 이 없는 창으로 확인한다.
    expect(redirectToRequiredAgreement({} as Window)).toBe(false);
  });

  // 차트 호스트는 동의 화면을 주 호스트로 보낸다. 세션 쿠키는 호스트 전용이라 거기서는 같은 세션이 아니다.
  it.each(['chart.picnic.fan', 'CHART.picnic.fan'])('차트 호스트(%s)에서는 이동하지 않고 false 다', (hostname) => {
    const { win, assign } = fakeWindow('/ko/charts/artists', '?id=1');
    (win.location as unknown as { hostname: string }).hostname = hostname;
    expect(redirectToRequiredAgreement(win)).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });

  it('주 호스트에서는 이동하고 true 다. 중복 방지 창 안의 두 번째 호출도 true 지만 다시 이동하지 않는다', () => {
    const { win, assign } = fakeWindow('/ko/charts/artists', '?id=1');
    (win.location as unknown as { hostname: string }).hostname = 'www.picnic.fan';
    expect(redirectToRequiredAgreement(win)).toBe(true);
    expect(redirectToRequiredAgreement(win)).toBe(true);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it('면제 화면에서는 false 다', () => {
    const { win, assign } = fakeWindow('/ko/terms');
    expect(redirectToRequiredAgreement(win)).toBe(false);
    expect(assign).not.toHaveBeenCalled();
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
    clearProfileConfirmation();
  });

  it('같은 사용자의 프로필이 로드됐을 때만 true 다', async () => {
    getState.mockReturnValue({ userProfile: { id: 'user-1' } });
    markProfileConfirmed('user-1');
    await expect(hasLoadedMemberProfile('user-1')).resolves.toBe(true);
    await expect(hasLoadedMemberProfile('user-2')).resolves.toBe(false);
    await expect(hasLoadedMemberProfile(null)).resolves.toBe(false);

    getState.mockReturnValue({ userProfile: null });
    await expect(hasLoadedMemberProfile('user-1')).resolves.toBe(false);
  });

  it('프로필 id 가 같아도 API 확인 기록이 없으면 false 다(개발 환경 가짜 프로필)', async () => {
    getState.mockReturnValue({ userProfile: { id: 'user-1' } });
    await expect(hasLoadedMemberProfile('user-1')).resolves.toBe(false);
    markProfileConfirmed('user-2');
    await expect(hasLoadedMemberProfile('user-1')).resolves.toBe(false);
  });

  it('상태를 읽지 못하면 false 다', async () => {
    getState.mockImplementation(() => { throw new Error('boom'); });
    await expect(hasLoadedMemberProfile('user-1')).resolves.toBe(false);
  });
});

/**
 * 서버 액션은 페이지 주소로 가는 POST 라, 동의 전 회원에게는 미들웨어가 액션 실행 전에 JSON 403/503 으로 답한다.
 * Next 클라이언트는 이를 일반 오류로 던진다. 호출부는 거절을 받으면 동의 상태를 직접 다시 읽어 판단한다.
 */
describe('redirectIfAgreementRequired', () => {
  const IDENTITY = { key: 'user-1:s1', userId: 'user-1', accessToken: 'token-1', sessionId: 's1', email: null };
  const T = '2026-12-01T00:00:00Z';

  beforeEach(() => {
    readBrowserIdentity.mockReset();
    rpc.mockReset();
    readBrowserIdentity.mockResolvedValue(IDENTITY);
  });

  it('동의가 끝나지 않았으면 동의 화면으로 한 번 가고 redirected 다', async () => {
    rpc.mockResolvedValue({ data: { user_id: 'user-1', agreed: false, terms: null, privacy: null }, error: null });
    const { win, assign } = fakeWindow('/ko/mypage/qna/new');
    await expect(redirectIfAgreementRequired(win)).resolves.toBe('redirected');
    expect(rpc).toHaveBeenCalledWith('get_required_agreement_status', {}, 'token-1');
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/ko/required-agreement?returnTo=%2Fko%2Fmypage%2Fqna%2Fnew');
  });

  it('조회가 권한 거절(FORBIDDEN)이면 동의 화면으로 가고 redirected 다', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42501' } });
    const { win, assign } = fakeWindow('/ko/star-candy');
    await expect(redirectIfAgreementRequired(win)).resolves.toBe('redirected');
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it('그 밖의 조회 실패는 이동하지 않고 unavailable 이다', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '40001' } });
    const first = fakeWindow('/ko/star-candy');
    await expect(redirectIfAgreementRequired(first.win)).resolves.toBe('unavailable');
    expect(first.assign).not.toHaveBeenCalled();

    rpc.mockRejectedValue(new TypeError('Failed to fetch'));
    const second = fakeWindow('/ko/star-candy');
    await expect(redirectIfAgreementRequired(second.win)).resolves.toBe('unavailable');
    expect(second.assign).not.toHaveBeenCalled();

    readBrowserIdentity.mockRejectedValue(new Error('BROWSER_SESSION_UNAVAILABLE'));
    const third = fakeWindow('/ko/star-candy');
    await expect(redirectIfAgreementRequired(third.win)).resolves.toBe('unavailable');
    expect(third.assign).not.toHaveBeenCalled();
  });

  it('세션이 없거나 동의가 끝났으면 이동하지 않고 not-required 다', async () => {
    readBrowserIdentity.mockResolvedValueOnce(null);
    const first = fakeWindow('/ko/star-candy');
    await expect(redirectIfAgreementRequired(first.win)).resolves.toBe('not-required');
    expect(rpc).not.toHaveBeenCalled();
    expect(first.assign).not.toHaveBeenCalled();

    rpc.mockResolvedValue({ data: { user_id: 'user-1', agreed: true, terms: T, privacy: T }, error: null });
    const second = fakeWindow('/ko/star-candy');
    await expect(redirectIfAgreementRequired(second.win)).resolves.toBe('not-required');
    expect(second.assign).not.toHaveBeenCalled();
  });

  // 동의가 필요해도 이 화면이 동의 화면으로 갈 수 없으면 떠나지 않는다. 호출부는 평소 일시 오류로 보여 준다.
  it.each([
    ['면제 화면', '/ko/terms', undefined],
    ['차트 호스트', '/ko/charts/artists', 'chart.picnic.fan'],
  ])('동의 미완료라도 %s 에서는 이동하지 않고 unavailable 이다', async (_name, pathname, hostname) => {
    rpc.mockResolvedValue({ data: { user_id: 'user-1', agreed: false, terms: null, privacy: null }, error: null });
    const { win, assign } = fakeWindow(pathname);
    if (hostname) (win.location as unknown as { hostname: string }).hostname = hostname;
    await expect(redirectIfAgreementRequired(win)).resolves.toBe('unavailable');
    expect(assign).not.toHaveBeenCalled();
  });

  it('동의 미완료이고 주 호스트면 지금처럼 이동하고 redirected 다', async () => {
    rpc.mockResolvedValue({ data: { user_id: 'user-1', agreed: false, terms: null, privacy: null }, error: null });
    const { win, assign } = fakeWindow('/ko/charts/artists');
    (win.location as unknown as { hostname: string }).hostname = 'www.picnic.fan';
    await expect(redirectIfAgreementRequired(win)).resolves.toBe('redirected');
    expect(assign).toHaveBeenCalledTimes(1);
  });
});
