/**
 * PICNIC-3353 /mypage/qna/new 이 useActionState 에 넘기는 액션.
 *
 * 테스트 환경의 React 18 에는 useActionState·useFormStatus 가 없어 대역으로 넘긴 액션만 붙잡는다.
 * 페이지는 서버 액션의 거절(미들웨어 JSON 403)을 오류 경계로 보내지 않고 동의 상태를 다시 확인해야 한다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  createQnaThreadAction: vi.fn(),
  redirectIfAgreementRequired: vi.fn(),
  captured: [] as Array<(state: unknown, formData: FormData) => Promise<unknown>>,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useActionState: (action: (state: unknown, formData: FormData) => Promise<unknown>, initial: unknown) => {
      mocks.captured.push(action);
      return [initial, vi.fn()];
    },
  };
});
vi.mock('react-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-dom')>()),
  useFormStatus: () => ({ pending: false }),
}));
vi.mock('@/app/actions/qna', () => ({ createQnaThreadAction: mocks.createQnaThreadAction }));
vi.mock('@/lib/required-agreement/handle-required-agreement', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/required-agreement/handle-required-agreement')>()),
  redirectIfAgreementRequired: mocks.redirectIfAgreementRequired,
}));
vi.mock('@/components/client/qna/AttachmentPicker', () => ({ default: () => null }));
vi.mock('@/hooks/useWithdrawalGuard', () => ({ useWithdrawalGuard: () => vi.fn() }));
vi.mock('@/hooks/useLanguage', () => ({ useLanguage: () => ({ currentLanguage: 'ko' }) }));
vi.mock('@/hooks/useTranslations', () => ({ useTranslations: () => ({ tDynamic: (key: string) => key }) }));

import NewQnaPage from '@/app/[lang]/(mypage)/mypage/qna/new/page';

beforeEach(() => {
  mocks.captured.length = 0;
  mocks.createQnaThreadAction.mockReset();
  mocks.redirectIfAgreementRequired.mockReset();
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ success: true, data: [] }) })));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('/mypage/qna/new — 서버 액션 거절', () => {
  it('미들웨어 403 으로 액션이 거절되면 동의 상태를 다시 읽고 REQUIRED_AGREEMENT 상태로 바꾼다', async () => {
    mocks.createQnaThreadAction.mockRejectedValue(new Error('An unexpected response was received from the server.'));
    mocks.redirectIfAgreementRequired.mockResolvedValue('redirected');
    render(<NewQnaPage />);
    const action = mocks.captured.at(-1);
    expect(action).toBeTypeOf('function');
    await expect(action!({ error: null }, new FormData())).resolves.toEqual({ error: null, code: 'REQUIRED_AGREEMENT' });
    expect(mocks.redirectIfAgreementRequired).toHaveBeenCalledTimes(1);
  });
});
