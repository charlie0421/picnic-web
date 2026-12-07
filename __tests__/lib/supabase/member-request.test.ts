/**
 * PICNIC-3353 D12: openMemberRequest — 확인 기록이 가리키는 회원의 세션 토큰으로만 회원 요청을 연다.
 *
 * 순서: (1) 바깥 신호가 이미 중단됐으면 null (2) 기록이 그 회원이 아니면 null (3) 감시 시작
 * (4) 세션 읽기 (5) 그사이 중단됐으면 null (6) 세션·토큰이 없으면 null(기록은 그대로)
 * (7) 다른 사용자의 세션이면 기록 무효화 후 null (8) 요청 객체.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 남아 있는 감시 수를 센다.
vi.mock('@/lib/supabase/auth-store-profile-confirmation', async (importOriginal) =>
  (await import('../../helpers/profile-confirmation-watches')).withWatchCounting(await importOriginal()));

import { createMemberRequestDeadline, openMemberRequest, untilAborted } from '@/lib/supabase/member-request';
import { activeWatches } from '../../helpers/profile-confirmation-watches';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  getProfileConfirmationEpoch,
  markProfileConfirmed,
} from '@/lib/supabase/auth-store-profile-confirmation';

const U1 = 'user-1';
const U2 = 'user-2';
type Session = { user: { id: string }; access_token: string } | null;
const sessionOf = (id: string): Session => ({ user: { id }, access_token: `token-${id}` });

function clientWith(read: () => Promise<{ data: { session: Session } }>) {
  return { auth: { getSession: vi.fn(read) } };
}

async function watcherCount(): Promise<number> {
  return activeWatches.count;
}

beforeEach(() => clearProfileConfirmation());
afterEach(() => clearProfileConfirmation());

describe('openMemberRequest', () => {
  it('(1) 바깥 신호가 이미 중단됐으면 세션을 읽지 않고 감시도 남기지 않는다', async () => {
    markProfileConfirmed(U1);
    const outer = new AbortController();
    outer.abort();
    const client = clientWith(async () => ({ data: { session: sessionOf(U1) } }));
    await expect(openMemberRequest(client, U1, { outer: outer.signal })).resolves.toBeNull();
    expect(client.auth.getSession).not.toHaveBeenCalled();
    expect(await watcherCount()).toBe(0);
  });

  it('(2) 기록이 그 회원이 아니면 세션을 읽지 않고 null', async () => {
    const client = clientWith(async () => ({ data: { session: sessionOf(U1) } }));
    await expect(openMemberRequest(client, U1)).resolves.toBeNull();
    markProfileConfirmed(U2);
    await expect(openMemberRequest(client, U1)).resolves.toBeNull();
    expect(client.auth.getSession).not.toHaveBeenCalled();
    expect(await watcherCount()).toBe(0);
  });

  it('(8) 그 회원의 세션이면 그 세션의 토큰을 고정한 요청을 준다', async () => {
    markProfileConfirmed(U1);
    const client = clientWith(async () => ({ data: { session: sessionOf(U1) } }));
    const request = await openMemberRequest(client, U1);
    expect(request).not.toBeNull();
    expect(request!.userId).toBe(U1);
    expect(request!.accessToken).toBe('token-user-1');
    expect(request!.authorization).toBe('Bearer token-user-1');
    expect(request!.signal.aborted).toBe(false);
    expect(request!.lost()).toBe(false);
    expect(await watcherCount()).toBe(1);
    request!.close();
    request!.close();
    expect(await watcherCount()).toBe(0);
    // close 는 중단하지 않는다.
    expect(request!.signal.aborted).toBe(false);
  });

  it('(3) 요청을 연 뒤 기록을 잃으면 신호를 중단하고 lost 가 true, 감시를 멈춘다', async () => {
    markProfileConfirmed(U1);
    const client = clientWith(async () => ({ data: { session: sessionOf(U1) } }));
    const request = await openMemberRequest(client, U1);
    clearProfileConfirmation();
    expect(request!.signal.aborted).toBe(true);
    expect(request!.lost()).toBe(true);
    expect(await watcherCount()).toBe(0);
    request!.close();
  });

  it('(5) 세션을 기다리는 사이 기록을 잃으면 null, 감시도 남기지 않는다', async () => {
    markProfileConfirmed(U1);
    let answer: (value: { data: { session: Session } }) => void = () => {};
    const client = clientWith(() => new Promise((resolve) => { answer = resolve; }));
    const pending = openMemberRequest(client, U1);
    await Promise.resolve();
    expect(await watcherCount()).toBe(1);
    clearProfileConfirmation();
    expect(await watcherCount()).toBe(0);
    answer({ data: { session: sessionOf(U1) } });
    await expect(pending).resolves.toBeNull();
  });

  it('(5) 세션을 기다리는 사이 바깥 신호가 중단되면 null 이고, 감시를 바로 멈추며 바깥 신호는 건드리지 않는다', async () => {
    markProfileConfirmed(U1);
    const outer = new AbortController();
    let answer: (value: { data: { session: Session } }) => void = () => {};
    const client = clientWith(() => new Promise((resolve) => { answer = resolve; }));
    const pending = openMemberRequest(client, U1, { outer: outer.signal });
    await Promise.resolve();
    outer.abort();
    // 세션 읽기가 끝나지 않아도 감시는 이미 멈췄다(m1).
    expect(await watcherCount()).toBe(0);
    answer({ data: { session: sessionOf(U1) } });
    await expect(pending).resolves.toBeNull();
    expect(getConfirmedProfileUserId()).toBe(U1);
  });

  it('(5) 세션 읽기가 끝나지 않아도 바깥 신호가 중단되면 답을 기다리지 않고 바로 null 이다', async () => {
    markProfileConfirmed(U1);
    const outer = new AbortController();
    const client = clientWith(() => new Promise(() => {}));
    let outcome: unknown = 'pending';
    void openMemberRequest(client, U1, { outer: outer.signal }).then((value) => { outcome = value; });
    await Promise.resolve();
    expect(activeWatches.count).toBe(1);
    outer.abort();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(outcome).toBeNull();
    expect(activeWatches.count).toBe(0);
    expect(getConfirmedProfileUserId()).toBe(U1);
  });

  it('(5) 세션 읽기가 끝나지 않아도 기록을 잃으면 답을 기다리지 않고 바로 null 이다', async () => {
    markProfileConfirmed(U1);
    const client = clientWith(() => new Promise(() => {}));
    let outcome: unknown = 'pending';
    void openMemberRequest(client, U1).then((value) => { outcome = value; });
    await Promise.resolve();
    clearProfileConfirmation();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(outcome).toBeNull();
    expect(activeWatches.count).toBe(0);
  });

  it('(6) 세션 읽기가 동기로 던져도 null 이고 감시를 남기지 않는다', async () => {
    markProfileConfirmed(U1);
    const client = { auth: { getSession: vi.fn(() => { throw new Error('sync'); }) } };
    await expect(openMemberRequest(client as never, U1)).resolves.toBeNull();
    expect(getConfirmedProfileUserId()).toBe(U1);
    expect(activeWatches.count).toBe(0);
  });

  it('race: 요청 신호가 중단되면 SDK 의 답을 기다리지 않고 AbortError 로 끝난다', async () => {
    markProfileConfirmed(U1);
    const client = clientWith(async () => ({ data: { session: sessionOf(U1) } }));
    const request = await openMemberRequest(client, U1);
    const raced = request!.race(new Promise(() => {}));
    clearProfileConfirmation();
    await expect(raced).rejects.toMatchObject({ name: 'AbortError' });
    request!.close();
  });

  it('요청을 연 뒤 바깥 신호가 중단되면 요청 신호도 중단되고 감시를 멈춘다. 반대로 요청은 바깥을 중단하지 않는다', async () => {
    markProfileConfirmed(U1);
    const outer = new AbortController();
    const client = clientWith(async () => ({ data: { session: sessionOf(U1) } }));
    const request = await openMemberRequest(client, U1, { outer: outer.signal });
    outer.abort();
    expect(request!.signal.aborted).toBe(true);
    expect(request!.lost()).toBe(false);
    expect(await watcherCount()).toBe(0);

    const outer2 = new AbortController();
    const second = await openMemberRequest(client, U1, { outer: outer2.signal });
    clearProfileConfirmation();
    expect(second!.signal.aborted).toBe(true);
    expect(outer2.signal.aborted).toBe(false);
  });

  it('close 는 바깥 신호의 리스너를 떼어 낸다', async () => {
    markProfileConfirmed(U1);
    const outer = new AbortController();
    const remove = vi.spyOn(outer.signal, 'removeEventListener');
    const client = clientWith(async () => ({ data: { session: sessionOf(U1) } }));
    const request = await openMemberRequest(client, U1, { outer: outer.signal });
    request!.close();
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    outer.abort();
    expect(request!.signal.aborted).toBe(false);
  });

  it.each([
    ['세션 없음', async () => ({ data: { session: null } })],
    ['토큰 없음', async () => ({ data: { session: { user: { id: U1 }, access_token: '' } as Session } })],
    ['읽기 예외', async () => { throw new Error('lock timeout'); }],
  ])('(6) %s: null 이고 기록·세대를 건드리지 않는다', async (_name, read) => {
    markProfileConfirmed(U1);
    const epoch = getProfileConfirmationEpoch();
    const client = clientWith(read as () => Promise<{ data: { session: Session } }>);
    await expect(openMemberRequest(client, U1)).resolves.toBeNull();
    expect(getConfirmedProfileUserId()).toBe(U1);
    expect(getProfileConfirmationEpoch()).toBe(epoch);
    expect(await watcherCount()).toBe(0);
  });

  it('(7) 다른 사용자의 세션이면 기록을 무효화하고(세대 +1) null', async () => {
    markProfileConfirmed(U1);
    const epoch = getProfileConfirmationEpoch();
    const client = clientWith(async () => ({ data: { session: sessionOf(U2) } }));
    await expect(openMemberRequest(client, U1)).resolves.toBeNull();
    expect(getConfirmedProfileUserId()).toBeNull();
    expect(getProfileConfirmationEpoch()).toBe(epoch + 1);
    expect(await watcherCount()).toBe(0);
  });
});

describe('untilAborted', () => {
  it('신호가 중단되지 않으면 work 의 값으로 끝나고 리스너를 뗀다', async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    await expect(untilAborted(Promise.resolve(7), controller.signal)).resolves.toBe(7);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('신호가 중단되지 않으면 work 의 거절을 그대로 돌려준다', async () => {
    const controller = new AbortController();
    const failure = new Error('boom');
    await expect(untilAborted(Promise.reject(failure), controller.signal)).rejects.toBe(failure);
  });

  it('이미 중단된 신호면 바로 AbortError 로 끝난다', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(untilAborted(new Promise(() => {}), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('나중에 중단되면 그때 AbortError 로 끝난다', async () => {
    const controller = new AbortController();
    let outcome: unknown = 'pending';
    untilAborted(new Promise(() => {}), controller.signal).catch((error) => { outcome = error; });
    await Promise.resolve();
    expect(outcome).toBe('pending');
    controller.abort();
    await Promise.resolve();
    expect(outcome).toMatchObject({ name: 'AbortError' });
  });

  it('중단이 먼저 오면 자기가 붙인 중단 리스너를 뗀다(끝나지 않는 work 가 신호를 잡고 있어도 남지 않게)', async () => {
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const raced = untilAborted(new Promise(() => {}), controller.signal);
    const listener = add.mock.calls.find(([type]) => type === 'abort')?.[1];
    expect(listener).toEqual(expect.any(Function));
    controller.abort();
    await expect(raced).rejects.toMatchObject({ name: 'AbortError' });
    expect(remove).toHaveBeenCalledWith('abort', listener);
  });

  it('중단 뒤에 온 work 의 값·거절은 버리고, 처리되지 않은 거절도 남기지 않는다', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const late = new AbortController();
      let fail: (error: unknown) => void = () => {};
      const work = new Promise((_resolve, reject) => { fail = reject; });
      const raced = untilAborted(work, late.signal);
      late.abort();
      await expect(raced).rejects.toMatchObject({ name: 'AbortError' });
      fail(new Error('late'));

      const early = new AbortController();
      early.abort();
      let failEarly: (error: unknown) => void = () => {};
      const earlyWork = new Promise((_resolve, reject) => { failEarly = reject; });
      await expect(untilAborted(earlyWork, early.signal)).rejects.toMatchObject({ name: 'AbortError' });
      failEarly(new Error('late'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('createMemberRequestDeadline', () => {
  afterEach(() => vi.useRealTimers());

  it('상한이 지나면 신호를 중단하고, 끝나지 않은 세션 읽기의 감시도 놓게 한다', async () => {
    vi.useFakeTimers();
    markProfileConfirmed(U1);
    const deadline = createMemberRequestDeadline(1000);
    void openMemberRequest(clientWith(() => new Promise(() => {})), U1, { outer: deadline.signal });
    expect(await watcherCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(deadline.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(deadline.signal.aborted).toBe(true);
    expect(await watcherCount()).toBe(0);
  });

  it('clear 뒤에는 중단하지 않는다', async () => {
    vi.useFakeTimers();
    const deadline = createMemberRequestDeadline(1000);
    deadline.clear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(deadline.signal.aborted).toBe(false);
  });
});
