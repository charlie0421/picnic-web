// @vitest-environment node
/**
 * PICNIC-3353 PostgREST 오류 분류기.
 *
 * PGRST301·PGRST302·PGRST303·28000 은 세션(JWT) 거절이다. 그 밖의 코드는 세션 거절이 아니다.
 * 서버 판정과 브라우저 클라이언트가 같은 분류기를 쓴다.
 */
import { describe, expect, it } from 'vitest';
import {
  isSessionJwtError,
  PERMISSION_DENIED_CODE,
  postgrestErrorCode,
  SESSION_JWT_ERROR_CODES,
} from '@/lib/required-agreement/postgrest-auth';

describe('SESSION_JWT_ERROR_CODES', () => {
  it('정확히 네 코드다', () => {
    expect([...SESSION_JWT_ERROR_CODES].sort()).toEqual(['28000', 'PGRST301', 'PGRST302', 'PGRST303']);
    expect(PERMISSION_DENIED_CODE).toBe('42501');
  });
});

describe('isSessionJwtError', () => {
  it.each(['PGRST301', 'PGRST302', 'PGRST303', '28000'])('%s 는 세션 거절이다', (code) => {
    expect(isSessionJwtError({ code, message: 'x' })).toBe(true);
  });

  it.each(['42501', '40001', '22023', '57014', 'PGRST202', 'PGRST116', ''])('%p 는 세션 거절이 아니다', (code) => {
    expect(isSessionJwtError({ code })).toBe(false);
  });

  it('오류 객체가 아니거나 code 가 문자열이 아니면 세션 거절이 아니다', () => {
    expect(isSessionJwtError(null)).toBe(false);
    expect(isSessionJwtError(undefined)).toBe(false);
    expect(isSessionJwtError('PGRST303')).toBe(false);
    expect(isSessionJwtError({ code: 303 })).toBe(false);
    expect(isSessionJwtError({})).toBe(false);
  });
});

describe('postgrestErrorCode', () => {
  it('문자열 code 만 돌려준다', () => {
    expect(postgrestErrorCode({ code: 'PGRST303', message: 'JWT expired' })).toBe('PGRST303');
    expect(postgrestErrorCode({ code: 303 })).toBe('');
    expect(postgrestErrorCode(null)).toBe('');
    expect(postgrestErrorCode(new Error('boom'))).toBe('');
    expect(postgrestErrorCode('42501')).toBe('');
  });
});
