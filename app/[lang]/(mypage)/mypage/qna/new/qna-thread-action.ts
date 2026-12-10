/**
 * 문의 작성 서버 액션의 필수 약관 동의 거절 처리 (PICNIC-3353).
 *
 * 서버 액션은 페이지 주소로 가는 POST 라, 동의 전 회원에게는 미들웨어가 액션 실행 전에
 * JSON 403/503 으로 답한다. Next 클라이언트는 이를 일반 오류로 던져 오류 경계로 보낸다.
 * 거절을 받으면 동의 상태를 다시 읽어, 페이지가 이미 다루는 code 상태로 바꾼다.
 */
import {
  redirectIfAgreementRequired,
  REQUIRED_AGREEMENT_CODE,
  REQUIRED_AGREEMENT_UNAVAILABLE_CODE,
  type AgreementRequirementCheck,
} from '@/lib/required-agreement/handle-required-agreement';

export type QnaThreadState = { error: string | null; code?: string };

export function withRequiredAgreementRecovery(
  action: (state: QnaThreadState, formData: FormData) => Promise<QnaThreadState>,
  check: () => Promise<AgreementRequirementCheck> = redirectIfAgreementRequired,
): (state: QnaThreadState, formData: FormData) => Promise<QnaThreadState> {
  return async (state, formData) => {
    try {
      return await action(state, formData);
    } catch (error) {
      const result = await check();
      // 이미 동의 화면으로 보냈다. 실패 문구 없이 멈춘다(다시 제출하지 않는다).
      if (result === 'redirected') return { error: null, code: REQUIRED_AGREEMENT_CODE };
      // 동의 상태를 읽지 못했다. 페이지가 번역된 일시 오류 문구를 보여 준다.
      if (result === 'unavailable') return { error: null, code: REQUIRED_AGREEMENT_UNAVAILABLE_CODE };
      throw error;
    }
  };
}
