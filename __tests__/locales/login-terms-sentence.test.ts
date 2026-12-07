/**
 * PICNIC-3353 D11: 로그인 화면의 동의 안내는 "로그인 후 [이용약관] 과 [개인정보 처리방침] 에 동의해야 …" 한 문장이다.
 * login_terms_and 는 그 문장 가운데에 오므로 대문자로 시작하지 않는다.
 */
import { describe, expect, it } from 'vitest';

import vi from '@/public/locales/vi.json';

describe('login_terms_and (문장 가운데 접속사)', () => {
  it('vi 는 소문자 "và" 다', () => {
    expect((vi as Record<string, string>).login_terms_and).toBe('và');
  });
});
