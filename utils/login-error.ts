/** 로그인 실패 화면(`/{lang}/login/error`)의 이유. 오류 내용은 주소에 싣지 않고 이 값만 싣는다. */
export const LOGIN_ERROR_REASONS = ['exchange_failed', 'cancelled', 'check_failed'] as const;
export type LoginErrorReason = (typeof LOGIN_ERROR_REASONS)[number];

/** 주소의 값을 이유로 바꾼다. 모르는 값은 가장 흔한 실패로 본다. */
export const loginErrorReason = (value: string | null | undefined): LoginErrorReason =>
  LOGIN_ERROR_REASONS.find((reason) => reason === value) ?? 'exchange_failed';

type Param = string | string[] | null | undefined;
const first = (value: Param) => (Array.isArray(value) ? value[0] : value);

/**
 * 제공자가 돌려준 오류. 사용자가 그만둔 것은 실패로 안내하지 않는다(Google 은 access_denied, Apple 은 user_cancelled_*).
 * Supabase 는 정지된 계정과 막힌 가입도 access_denied 로 알리지만, 그때는 error_code 가 함께 온다.
 */
export const providerErrorReason = (params: { error?: Param; error_code?: Param }): LoginErrorReason =>
  !first(params.error_code) && /^(access_denied$|user_cancelled)/.test(first(params.error) ?? '') ? 'cancelled' : 'exchange_failed';

/** 로그인 실패 화면의 경로. 언어를 모르면 middleware 가 붙인다. */
export const loginErrorPath = (reason: LoginErrorReason, lang?: string): string =>
  `${lang ? `/${lang}` : ''}/login/error?reason=${reason}`;
