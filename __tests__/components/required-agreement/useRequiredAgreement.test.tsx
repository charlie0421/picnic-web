/**
 * PICNIC-3353 동의 화면 훅: 동작은 사용자가 본 신원에만 묶인다.
 *
 * 다른 탭의 로그인으로 재확인이 새 계정을 채택하면, 렌더 전에 실행된 이전 렌더의 핸들러가
 * 새 계정의 토큰으로 제출하거나 새 계정을 탈퇴시키면 안 된다.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readStatus = vi.fn();
const submit = vi.fn();
vi.mock('@/lib/required-agreement/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/required-agreement/client')>();
  return { ...actual, createRequiredAgreementClient: () => ({ readStatus, submit }) };
});

const readBrowserIdentity = vi.fn();
const clearSessionIfCurrent = vi.fn();
vi.mock('@/lib/required-agreement/browser-identity', () => ({
  readBrowserIdentity: () => readBrowserIdentity(),
  clearSessionIfCurrent: (key: string) => clearSessionIfCurrent(key),
}));

vi.mock('@/lib/required-agreement/browser-transport', () => ({
  browserAgreementTransport: { rpc: vi.fn() },
}));

import { useRequiredAgreement } from '@/components/client/auth/required-agreement/useRequiredAgreement';

const USER_1 = '11111111-1111-4111-8111-111111111111';
const USER_2 = '22222222-2222-4222-8222-222222222222';

const identity = (userId = USER_1, sessionId = 's1') => ({
  key: `${userId}:${sessionId}`,
  userId,
  accessToken: `token-${userId}-${sessionId}`,
  sessionId,
  email: `${userId}@example.com`,
});
const pending = (userId = USER_1) => ({ userId, agreed: false, terms: null, privacy: null });

const replace = vi.fn();
const fetchMock = vi.fn();
const originalLocation = window.location;

beforeEach(() => {
  readStatus.mockReset();
  submit.mockReset();
  readBrowserIdentity.mockReset();
  clearSessionIfCurrent.mockReset();
  replace.mockReset();
  fetchMock.mockReset();
  readBrowserIdentity.mockResolvedValue(identity());
  readStatus.mockResolvedValue(pending());
  clearSessionIfCurrent.mockReturnValue('cleared');
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: { ...originalLocation, pathname: '/ko/required-agreement', search: '', replace, reload: vi.fn() },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: originalLocation });
});

async function renderRequired() {
  const hook = renderHook(() => useRequiredAgreement({ lang: 'ko', returnTo: '/ko/vote/1', reason: null }));
  await waitFor(() => expect(hook.result.current.phase).toBe('required'));
  return hook;
}

/**
 * 포커스 재확인이 B 를 채택하게 하고, React 가 다시 렌더하기 전에 stale 핸들러를 부른다.
 * act 안의 상태 갱신은 act 가 끝날 때 반영되므로, 그 안에서 부르면 렌더 전의 실행이 된다.
 */
async function adoptOtherAccountThen(run: () => Promise<void>) {
  const other = identity(USER_2, 's9');
  readBrowserIdentity.mockResolvedValue(other);
  // B 의 상태 조회는 끝나지 않게 둔다. 화면은 B 로 바뀌는 중이다.
  readStatus.mockReturnValue(new Promise(() => {}));
  const adoptedB = () => readStatus.mock.calls.some(([subject]) => subject?.userId === USER_2);
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    // 재확인의 readBrowserIdentity 가 끝나고 adopt(B) 가 identityRef 를 바꿀 때까지 마이크로태스크만 돌린다.
    for (let i = 0; i < 20 && !adoptedB(); i += 1) await Promise.resolve();
    expect(adoptedB()).toBe(true);
    await run();
  });
}

describe('useRequiredAgreement — 사용자가 본 신원에 묶인 동작', () => {
  it('재확인이 다른 계정을 채택한 뒤 이전 렌더의 submit 은 아무것도 보내지 않는다', async () => {
    const { result } = await renderRequired();
    act(() => {
      result.current.setTermsChecked(true);
      result.current.setPrivacyChecked(true);
    });
    const staleSubmit = result.current.submit;

    await adoptOtherAccountThen(() => staleSubmit());

    expect(submit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('재확인이 다른 계정을 채택한 뒤 이전 렌더의 confirmWithdraw 는 탈퇴를 요청하지 않는다', async () => {
    const { result } = await renderRequired();
    act(() => result.current.openWithdraw());
    act(() => result.current.setWithdrawAck(true));
    const staleConfirm = result.current.confirmWithdraw;

    await adoptOtherAccountThen(() => staleConfirm());

    expect(fetchMock).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(clearSessionIfCurrent).not.toHaveBeenCalled();
  });
});
