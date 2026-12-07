// @vitest-environment node
/**
 * PICNIC-3353 필수 약관 동의 공용 계약.
 *
 * 미들웨어(Edge)·서버·브라우저가 함께 쓰는 순수 로직이다.
 * 상태 해석, 경로 분류(D2·D3), 복귀 경로 검증(Review Focus 4), JWT 클레임 읽기를 확인한다.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  AgreementContractError,
  agreementPagePath,
  agreementPathKind,
  decodeJwtClaims,
  isAgreementComplete,
  localeOfPath,
  parseAgreementState,
  REQUIRED_AGREEMENT_SEGMENT,
  REQUIRED_AGREEMENT_STATUS_RPC,
  REQUIRED_AGREEMENT_SUBMIT_RPC,
  safeReturnPath,
  sameAgreementState,
  SELF_DELETE_API_PATH,
  SELF_DELETE_CONFIRMATION,
} from '@/lib/required-agreement/contract';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const T1 = '2026-12-01T09:00:00.000Z';

const raw = (overrides: Record<string, unknown> = {}) => ({
  user_id: USER_ID,
  agreed: true,
  terms: T1,
  privacy: T1,
  ...overrides,
});

describe('상수', () => {
  it('고정 서버 계약과 경로 이름', () => {
    expect(REQUIRED_AGREEMENT_STATUS_RPC).toBe('get_required_agreement_status');
    expect(REQUIRED_AGREEMENT_SUBMIT_RPC).toBe('submit_required_agreement');
    expect(REQUIRED_AGREEMENT_SEGMENT).toBe('required-agreement');
    expect(SELF_DELETE_API_PATH).toBe('/api/account/self-delete');
    expect(SELF_DELETE_CONFIRMATION).toBe('DELETE_MY_ACCOUNT');
  });
});

describe('parseAgreementState', () => {
  it('계약 형태를 해석한다', () => {
    expect(parseAgreementState(raw({ agreed: false, terms: null, privacy: null }))).toEqual({
      userId: USER_ID,
      agreed: false,
      terms: null,
      privacy: null,
    });
    expect(parseAgreementState(raw({ terms: '2026-12-01T09:00:00.123456+00:00' })).terms).toBe(
      '2026-12-01T09:00:00.123456+00:00',
    );
  });

  const { terms: _omitTerms, ...withoutTerms } = raw();
  const { user_id: _omitUser, ...withoutUser } = raw();

  it.each([
    ['배열', [raw()]],
    ['null', null],
    ['문자열', 'agreed'],
    ['user_id 없음', withoutUser],
    ['user_id 빈 문자열', raw({ user_id: '' })],
    ['agreed 가 boolean 아님', raw({ agreed: 'true' })],
    ['terms 키 없음', withoutTerms],
    ['ISO 가 아닌 시각', raw({ terms: 'not-a-date' })],
    ['날짜만 있는 시각', raw({ privacy: '2026-12-01' })],
    ['숫자 시각', raw({ privacy: 1764579600000 })],
  ])('%s → AgreementContractError', (_label, data) => {
    expect(() => parseAgreementState(data)).toThrow(AgreementContractError);
  });

  it('AgreementContractError 는 reason 을 가진다', () => {
    try {
      parseAgreementState(null);
      throw new Error('expected throw');
    } catch (error) {
      expect(error).toBeInstanceOf(AgreementContractError);
      expect((error as AgreementContractError).reason).toBe('NOT_OBJECT');
    }
  });
});

describe('isAgreementComplete', () => {
  it('같은 사용자의 agreed 와 두 시각이 모두 있을 때만 true', () => {
    expect(isAgreementComplete(parseAgreementState(raw()), USER_ID)).toBe(true);
  });

  it.each([
    ['다른 사용자', raw(), OTHER_ID],
    ['terms 만 있음', raw({ privacy: null }), USER_ID],
    ['privacy 만 있음', raw({ terms: null }), USER_ID],
    ['agreed: false', raw({ agreed: false }), USER_ID],
  ])('%s → false', (_label, data, userId) => {
    expect(isAgreementComplete(parseAgreementState(data), userId)).toBe(false);
  });
});

describe('sameAgreementState', () => {
  const base = parseAgreementState(raw());

  it('같은 순간이면 표기가 달라도 같다', () => {
    expect(sameAgreementState(base, parseAgreementState(raw()))).toBe(true);
    expect(
      sameAgreementState(
        parseAgreementState(raw({ terms: '2026-12-01T09:00:00+00:00', privacy: '2026-12-01T18:00:00+09:00' })),
        base,
      ),
    ).toBe(true);
  });

  it('사용자·agreed·시각이 다르면 다르다', () => {
    expect(sameAgreementState(base, parseAgreementState(raw({ user_id: OTHER_ID })))).toBe(false);
    expect(sameAgreementState(base, parseAgreementState(raw({ agreed: false })))).toBe(false);
    expect(sameAgreementState(base, parseAgreementState(raw({ privacy: '2026-12-01T09:00:01.000Z' })))).toBe(false);
    expect(sameAgreementState(base, parseAgreementState(raw({ privacy: null })))).toBe(false);
  });

  it('밀리초 아래 자릿수 차이도 구분한다', () => {
    const a = parseAgreementState(raw({ terms: '2026-12-01T09:00:00.123456Z' }));
    const b = parseAgreementState(raw({ terms: '2026-12-01T09:00:00.123457Z' }));
    const c = parseAgreementState(raw({ terms: '2026-12-01T09:00:00.12345600+00:00' }));
    expect(sameAgreementState(a, b)).toBe(false);
    expect(sameAgreementState(a, c)).toBe(true);
  });
});

describe('localeOfPath', () => {
  it.each([
    ['/ko', 'ko'],
    ['/ko/mypage', 'ko'],
    ['/zh-cn/vote/1', 'zh-cn'],
    ['/my', 'my'],
    ['/mypage', null],
    ['/KO/mypage', null],
    ['/', null],
    ['', null],
    ['/fr/vote', null],
  ])('%p → %p', (input, expected) => {
    expect(localeOfPath(input)).toBe(expected);
  });
});

describe('agreementPathKind', () => {
  it.each([
    '/ko/required-agreement',
    '/required-agreement',
    '/ko/terms',
    '/ko/terms/star-candy-refunds',
    '/ko/privacy',
    '/ko/login',
    '/ko/login/error',
    '/ko/review-login',
    '/auth/callback',
    '/ko/auth/loading',
    '/open-in-browser',
    '/en/open-in-browser/',
  ])('%s → exempt', (input) => {
    expect(agreementPathKind(input)).toBe('exempt');
  });

  it.each(['/ko/mypage/vote-history', '/mypage', '/ko/mypage', '/ads/shortform/player', '/ja/ads'])(
    '%s → member',
    (input) => {
      expect(agreementPathKind(input)).toBe('member');
    },
  );

  it.each([
    '/ko',
    '/',
    '/ko/vote/12',
    '/ko/termsx',
    '/ko/loginx',
    '/ko/mypagex',
    '/ko/ko/login',
    '/ko/vote/terms',
  ])('%s → public', (input) => {
    expect(agreementPathKind(input)).toBe('public');
  });

  it('인코딩된 세그먼트는 풀어서 비교한다', () => {
    expect(agreementPathKind('/ko/%6Dypage')).toBe('member');
    expect(agreementPathKind('/ko/%74erms')).toBe('exempt');
  });

  it('풀 수 없거나 경로를 바꾸는 세그먼트는 면제하지 않고 회원 화면으로 본다', () => {
    expect(agreementPathKind('/ko/terms/%E0%A4%A')).toBe('member');
    expect(agreementPathKind('/ko/terms%2F..%2Fmypage')).toBe('member');
    expect(agreementPathKind('/ko/login/%5C..')).toBe('member');
  });
});

describe('safeReturnPath', () => {
  it.each([
    [null],
    [undefined],
    [''],
    ['//evil.example'],
    ['//evil.example/ko'],
    ['https://evil.example'],
    ['javascript:alert(1)'],
    ['ko/vote'],
    ['/\\evil'],
    ['/%2F%2Fevil.example'],
    ['/%5Cevil.example'],
    ['/'],
    ['/ko/login'],
    ['/ko/login?error=withdrawn'],
    ['/ko/required-agreement?returnTo=/ko/mypage'],
    ['/required-agreement'],
    ['/ko/terms'],
    ['/ko/privacy'],
    ['/auth/callback?code=x'],
    ['/api/user/wallet'],
    ['/api'],
    ['/_next/static/x.js'],
    ['/ko/vote\u0000'],
    ['/ko/vote\n12'],
    ['/ko/vote\u007f'],
    [`/ko/${'a'.repeat(2045)}`],
  ])('%p → /ko', (input) => {
    expect(safeReturnPath(input as string | null | undefined, 'ko')).toBe('/ko');
  });

  it('2048자까지는 허용한다', () => {
    const value = `/ko/${'a'.repeat(2044)}`;
    expect(value.length).toBe(2048);
    expect(safeReturnPath(value, 'ko')).toBe(value);
  });

  it.each([
    ['/ko/vote/12?tab=a#x', '/ko/vote/12?tab=a#x'],
    ['/ko/mypage', '/ko/mypage'],
    ['/ko', '/ko'],
    ['/ja/vote/3', '/ja/vote/3'],
    ['/mypage', '/mypage'],
    ['/ko/termsx', '/ko/termsx'],
  ])('%p 는 그대로 %p', (input, expected) => {
    expect(safeReturnPath(input, 'ko')).toBe(expected);
  });

  it('지원하지 않는 언어는 기본 언어로 바꾼다', () => {
    expect(safeReturnPath(null, 'en')).toBe('/en');
    expect(safeReturnPath(null, '/evil.example')).toBe('/en');
    expect(safeReturnPath(null, 'fr')).toBe('/en');
  });
});

describe('agreementPagePath', () => {
  it('returnTo 를 인코딩해 붙인다', () => {
    expect(agreementPagePath('ko', '/ko/vote/12?tab=a')).toBe(
      '/ko/required-agreement?returnTo=%2Fko%2Fvote%2F12%3Ftab%3Da',
    );
  });

  it('기본값 returnTo 는 생략하고 reason 을 붙인다', () => {
    expect(agreementPagePath('ko', '/ko', 'unavailable')).toBe('/ko/required-agreement?reason=unavailable');
    expect(agreementPagePath('ko')).toBe('/ko/required-agreement');
    expect(agreementPagePath('ko', null, 'inactive')).toBe('/ko/required-agreement?reason=inactive');
  });

  it('returnTo 와 reason 을 함께 붙인다', () => {
    expect(agreementPagePath('en', '/en/mypage', 'unavailable')).toBe(
      '/en/required-agreement?returnTo=%2Fen%2Fmypage&reason=unavailable',
    );
  });

  it('위험한 returnTo 는 버린다', () => {
    expect(agreementPagePath('ko', '//evil.example')).toBe('/ko/required-agreement');
    expect(agreementPagePath('ko', '/ko/required-agreement?returnTo=/ko/mypage')).toBe('/ko/required-agreement');
  });

  it('지원하지 않는 언어는 기본 언어로 바꾼다', () => {
    expect(agreementPagePath('/evil.example')).toBe('/en/required-agreement');
  });
});

describe('decodeJwtClaims', () => {
  const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

  it('payload 를 읽는다 (서명은 검증하지 않는다)', () => {
    const token = `${enc({ alg: 'HS256' })}.${enc({ sub: USER_ID, session_id: 's1', name: '피크닉' })}.sig`;
    expect(decodeJwtClaims(token)).toEqual({ sub: USER_ID, session_id: 's1', name: '피크닉' });
  });

  it.each([null, undefined, 1, '', 'abc', 'a.!!!.c', `a.${enc([1, 2])}.c`, `a.${enc('x')}.c`])(
    '%p → null',
    (token) => {
      expect(decodeJwtClaims(token)).toBeNull();
    },
  );
});

describe('모듈 경계', () => {
  it('contract.ts 는 서버 전용 모듈을 임포트하지 않는다 (미들웨어·브라우저 공용)', () => {
    const source = readFileSync(path.join(process.cwd(), 'lib/required-agreement/contract.ts'), 'utf8');
    const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
    for (const specifier of imports) {
      expect(['next/headers', 'next/server', 'server-only', '@/lib/supabase/server']).not.toContain(specifier);
    }
  });
});
