/**
 * PICNIC-3353 /mypage/qna/new 서버 액션 거절 처리.
 *
 * 서버 액션은 페이지 주소로 가는 POST 라, 동의 전 회원에게는 미들웨어가 액션 실행 전에 JSON 403/503 으로 답한다.
 * Next 클라이언트는 이를 일반 오류로 던지므로, 그대로 두면 오류 경계로 간다.
 * 테스트 환경의 React 18 에는 useActionState 가 없어 페이지 대신 감싼 액션을 순수 함수로 검사한다.
 */
import { describe, expect, it, vi } from 'vitest';

import { withRequiredAgreementRecovery } from '@/app/[lang]/(mypage)/mypage/qna/new/qna-thread-action';
import {
  isRequiredAgreementResult,
  REQUIRED_AGREEMENT_CODE,
  REQUIRED_AGREEMENT_UNAVAILABLE_CODE,
} from '@/lib/required-agreement/handle-required-agreement';

type State = { error: string | null; code?: string };
const INITIAL: State = { error: null };
const form = () => new FormData();
const UNEXPECTED = new Error('An unexpected response was received from the server.');

describe('withRequiredAgreementRecovery (문의 작성 서버 액션)', () => {
  it('액션이 값을 돌려주면 그대로 쓰고 동의 상태를 다시 읽지 않는다', async () => {
    const action = vi.fn(async () => ({ error: 'title_required' }));
    const check = vi.fn();
    const wrapped = withRequiredAgreementRecovery(action, check);
    await expect(wrapped(INITIAL, form())).resolves.toEqual({ error: 'title_required' });
    expect(check).not.toHaveBeenCalled();
  });

  it('거절 뒤 동의 화면으로 보냈으면 오류 문구 없이 REQUIRED_AGREEMENT 상태다', async () => {
    const wrapped = withRequiredAgreementRecovery(
      vi.fn(async () => { throw UNEXPECTED; }),
      vi.fn(async () => 'redirected' as const),
    );
    const state = await wrapped(INITIAL, form());
    expect(state).toEqual({ error: null, code: REQUIRED_AGREEMENT_CODE });
    expect(isRequiredAgreementResult(state)).toBe(true);
  });

  it('거절 뒤 동의 상태를 읽지 못했으면 REQUIRED_AGREEMENT_UNAVAILABLE 상태다', async () => {
    const wrapped = withRequiredAgreementRecovery(
      vi.fn(async () => { throw UNEXPECTED; }),
      vi.fn(async () => 'unavailable' as const),
    );
    await expect(wrapped(INITIAL, form())).resolves.toEqual({
      error: null,
      code: REQUIRED_AGREEMENT_UNAVAILABLE_CODE,
    });
  });

  it('동의와 관계없는 거절은 원래 오류를 다시 던진다', async () => {
    const check = vi.fn(async () => 'not-required' as const);
    const wrapped = withRequiredAgreementRecovery(vi.fn(async () => { throw UNEXPECTED; }), check);
    await expect(wrapped(INITIAL, form())).rejects.toBe(UNEXPECTED);
    expect(check).toHaveBeenCalledTimes(1);
  });
});
