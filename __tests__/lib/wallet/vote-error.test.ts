import { describe, it, expect } from 'vitest';
import { mapVoteEdgeError } from '@/lib/wallet/vote-error';

describe('mapVoteEdgeError', () => {
  it('에러 body 의 error 문자열을 그대로 코드로 쓴다', () => {
    expect(mapVoteEdgeError(409, { error: 'WALLET_INSUFFICIENT_BALANCE' }))
      .toEqual({ status: 409, error: 'WALLET_INSUFFICIENT_BALANCE' });
  });
  it('구조화된 동의 거절에서 서버의 안내 문구와 코드를 보존한다', () => {
    const message = '투표하려면 필수 약관에 동의해 주세요.';
    expect(mapVoteEdgeError(403, { error: { code: 'REQUIRED_AGREEMENT', message } }))
      .toEqual({ status: 403, error: message, code: 'REQUIRED_AGREEMENT' });
  });

  it('투표 기간이 끝난 경우에는 동의 거절로 처리하지 않는다', () => {
    expect(mapVoteEdgeError(403, { error: 'VOTE_CLOSED' }))
      .toEqual({ status: 403, error: 'VOTE_CLOSED' });
  });

  it('body 를 못 읽으면 status 만 유지하고 일반 메시지', () => {
    expect(mapVoteEdgeError(500, undefined))
      .toEqual({ status: 500, error: 'VOTE_SUBMIT_FAILED' });
  });
  it('status 가 없으면 500', () => {
    expect(mapVoteEdgeError(undefined as unknown as number, null).status).toBe(500);
  });
});
