/**
 * PICNIC-3353 D12: openMemberChannel — 채널 JOIN 은 기록이 그 회원을 가리키고, 세션이 그 회원이며,
 * 소켓이 이미 연결돼 있고, 소켓 토큰이 그 세션의 토큰일 때만 같은 동기 단계에서 보낸다.
 * 연결되지 않은 소켓에 subscribe() 하면 JOIN 이 sendBuffer 에 남아 기록을 잃은 뒤에도 나간다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/auth-store-profile-confirmation', async (importOriginal) =>
  (await import('../../helpers/profile-confirmation-watches')).withWatchCounting(await importOriginal()));

import {
  MEMBER_REALTIME_MAX_CONNECTS,
  MEMBER_REALTIME_POLL_MS,
  MEMBER_REALTIME_RECONNECT_MS,
  openMemberChannel,
} from '@/lib/supabase/member-realtime';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  markProfileConfirmed,
} from '@/lib/supabase/auth-store-profile-confirmation';
import { activeWatches } from '../../helpers/profile-confirmation-watches';
import { createFakeRealtimeClient, fakeJwt } from '../../helpers/fake-realtime-client';

const U1 = 'user-1';
let sessionUser: string | null = U1;
let fake: ReturnType<typeof createFakeRealtimeClient>;
const bind = vi.fn((channel: any) => channel.on('postgres_changes', { table: 'qna_threads' }, () => {}));

const flush = () => vi.advanceTimersByTimeAsync(0);
const start = () => openMemberChannel(fake.client as any, { userId: U1, topic: 'qna_thread_list', bind });

beforeEach(() => {
  vi.useFakeTimers();
  sessionUser = U1;
  fake = createFakeRealtimeClient({ sessionUser: () => sessionUser });
  bind.mockClear();
  clearProfileConfirmation();
  markProfileConfirmed(U1);
});

afterEach(() => {
  clearProfileConfirmation();
  vi.useRealTimers();
});

describe('openMemberChannel', () => {
  it('연결되지 않은 동안 채널을 만들지 않고 subscribe 도 부르지 않는다. 연결되면 바로 구독한다', async () => {
    const stop = start();
    await flush();
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS * 4);
    expect(fake.client.channel).not.toHaveBeenCalled();

    fake.open();
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS);
    expect(fake.channels).toHaveLength(1);
    const [channel] = fake.channels;
    expect(channel.subscribe).toHaveBeenCalledTimes(1);
    expect(channel.joinedConnected).toBe(true);
    expect(channel.joinedToken).toBe('token-user-1');
    expect(bind).toHaveBeenCalledWith(channel);
    stop();
  });

  it('소켓 토큰이 세션 토큰과 다르면 setAuth 로 맞춘 뒤 그 토큰으로 구독한다', async () => {
    fake.open();
    fake.state.token = 'token-someone-else';
    const stop = start();
    await flush();
    expect(fake.setAuth).toHaveBeenCalledWith('token-user-1');
    expect(fake.channels[0].joinedToken).toBe('token-user-1');
    stop();
  });

  it('토큰이 이미 같으면 setAuth 를 부르지 않는다. 이미 연결된 소켓에는 connect 도 부르지 않는다', async () => {
    fake.open();
    fake.state.token = 'token-user-1';
    const stop = start();
    await flush();
    expect(fake.setAuth).not.toHaveBeenCalled();
    expect(fake.client.realtime.connect).not.toHaveBeenCalled();
    expect(fake.channels).toHaveLength(1);
    stop();
  });

  it('연결을 기다리는 사이 기록을 잃으면 구독하지 않고, 이 모듈이 연 빈 소켓을 닫는다', async () => {
    start();
    await flush();
    clearProfileConfirmation();
    expect(fake.client.realtime.disconnect).toHaveBeenCalledTimes(1);
    fake.open();
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS * 4);
    expect(fake.client.channel).not.toHaveBeenCalled();
    expect(activeWatches.count).toBe(0);
  });

  it('구독한 뒤 기록을 잃으면 지우는 호출 안에서 채널을 지운다', async () => {
    fake.open();
    start();
    await flush();
    const [channel] = fake.channels;
    clearProfileConfirmation();
    expect(fake.client.removeChannel).toHaveBeenCalledWith(channel);
    expect(activeWatches.count).toBe(0);
  });

  it('정리하면 채널을 지우고, 여러 번 불러도 한 번만 지운다', async () => {
    fake.open();
    const stop = start();
    await flush();
    stop();
    stop();
    expect(fake.client.removeChannel).toHaveBeenCalledTimes(1);
    expect(activeWatches.count).toBe(0);
  });

  it('연결 전에 정리하면 이 모듈이 연 빈 소켓을 닫는다. 다른 채널이 있으면 닫지 않는다', async () => {
    const stop = start();
    await flush();
    stop();
    expect(fake.client.realtime.disconnect).toHaveBeenCalledTimes(1);

    const other = createFakeRealtimeClient({ sessionUser: () => sessionUser });
    other.client.channel('someone-else');
    const stopOther = openMemberChannel(other.client as any, { userId: U1, topic: 'qna_thread_list', bind });
    await flush();
    stopOther();
    expect(other.client.realtime.disconnect).not.toHaveBeenCalled();
  });

  it('이미 연결된 소켓은 정리할 때 닫지 않는다', async () => {
    fake.open();
    const stop = start();
    await flush();
    stop();
    expect(fake.client.realtime.disconnect).not.toHaveBeenCalled();
  });

  it('세션이 다른 사용자면 채널을 만들지 않고 기록을 지운다', async () => {
    fake.open();
    sessionUser = 'user-2';
    start();
    await flush();
    expect(fake.client.channel).not.toHaveBeenCalled();
    expect(getConfirmedProfileUserId()).toBeNull();
  });

  it('기록이 없으면 세션도 읽지 않는다', async () => {
    clearProfileConfirmation();
    start();
    await flush();
    expect(fake.client.auth.getSession).not.toHaveBeenCalled();
    expect(fake.client.channel).not.toHaveBeenCalled();
  });

  it('토큰을 맞추지 못하면 몇 번만 다시 해 보고 구독하지 않는다', async () => {
    fake.open();
    fake.state.token = 'token-someone-else';
    fake.client.realtime.setAuth.mockImplementation(async () => {});
    const stop = start();
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS * 20);
    expect(fake.setAuth.mock.calls.length).toBeLessThanOrEqual(3);
    expect(fake.client.channel).not.toHaveBeenCalled();
    expect(activeWatches.count).toBe(0);
    stop();
  });

  it('구독할 때마다 다른 채널 이름을 쓴다(SDK 는 같은 이름의 기존 채널을 돌려준다)', async () => {
    fake.open();
    const first = start();
    await flush();
    first();
    const second = start();
    await flush();
    const names = fake.client.channel.mock.calls.map(([name]) => name as string);
    expect(names).toHaveLength(2);
    expect(names[0]).not.toBe(names[1]);
    expect(names.every((name) => name.startsWith('qna_thread_list:'))).toBe(true);
    second();
  });

  it('닫는 중인 소켓에는 connect 를 부르지 않고(SDK 가 무시한다), 닫힌 뒤에 불러 구독한다', async () => {
    // 연결 중이던 다른 구독이 정리되면 소켓이 닫는 중이 된다. 정상 종료 뒤에는 SDK 가 재연결하지 않는다.
    fake.beginClose();
    const stop = start();
    await flush();
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS * 4);
    expect(fake.client.realtime.connect).not.toHaveBeenCalled();

    fake.finishClose();
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS);
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(1);
    expect(fake.state.connecting).toBe(true);

    fake.open();
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS);
    expect(fake.channels).toHaveLength(1);
    expect(fake.channels[0].joinedConnected).toBe(true);
    expect(fake.channels[0].joinedToken).toBe('token-user-1');
    stop();
  });

  it('연결을 시작한 뒤 다른 곳에서 정상 종료하면 간격을 두고 다시 연결해 구독한다', async () => {
    const stop = start();
    await flush();
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(1);
    // 다른 구독의 정리나 SDK 의 빈 연결 종료. 정상 종료라 SDK 는 재연결하지 않는다.
    fake.state.connecting = false;
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_RECONNECT_MS - MEMBER_REALTIME_POLL_MS);
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS * 2);
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(2);
    fake.open();
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS);
    expect(fake.channels).toHaveLength(1);
    stop();
  });

  it('닫힌 채로 남는 소켓에는 connect 를 정한 횟수까지만 부른다', async () => {
    fake.client.realtime.connect.mockImplementation(() => {});
    const stop = start();
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_RECONNECT_MS * (MEMBER_REALTIME_MAX_CONNECTS + 3));
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(MEMBER_REALTIME_MAX_CONNECTS);
    expect(fake.client.auth.getSession).toHaveBeenCalledTimes(1);
    expect(fake.client.channel).not.toHaveBeenCalled();
    stop();
  });

  it('connect 가 던져도 실행이 깨지지 않고, 간격 뒤에 다시 연결해 구독한다', async () => {
    fake.client.realtime.connect.mockImplementationOnce(() => {
      throw new Error('WebSocket not available');
    });
    const stop = start();
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS * 4);
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(1);
    expect(fake.client.channel).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_RECONNECT_MS);
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(2);
    fake.open();
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS);
    expect(fake.channels).toHaveLength(1);
    expect(fake.channels[0].joinedConnected).toBe(true);
    stop();
    expect(activeWatches.count).toBe(0);
  });

  it('연결 중인 소켓에는 간격이 지나도 connect 를 다시 부르지 않는다', async () => {
    const stop = start();
    await flush();
    expect(fake.state.connecting).toBe(true);
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_RECONNECT_MS * 2 + 1_000);
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(1);
    stop();
  });

  it('시계가 뒤로 가면 간격이 지난 것으로 보고 다시 연결한다', async () => {
    vi.setSystemTime(new Date('2026-12-08T10:00:00Z'));
    const stop = start();
    await flush();
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(1);
    fake.state.connecting = false;
    vi.setSystemTime(new Date('2026-12-08T09:00:00Z'));
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS * 2);
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(2);
    stop();
  });

  it('비정상으로 닫힌 소켓(connect 가 아무것도 하지 않음)에는 간격 안에서 connect 를 한 번만 부르고 SDK 의 재연결을 기다린다', async () => {
    // phoenix 는 닫힌 conn 이 남아 있으면 connect() 를 무시한다. RealtimeClient.connect 는 그래도 부를 때마다
    // 연결 핸들러를 더하고 세션을 읽는다.
    fake.client.realtime.connect.mockImplementation(() => {});
    const stop = start();
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS * 40);
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(1);
    expect(fake.client.auth.getSession).toHaveBeenCalledTimes(1);
    expect(fake.client.channel).not.toHaveBeenCalled();

    fake.open();
    await vi.advanceTimersByTimeAsync(MEMBER_REALTIME_POLL_MS);
    expect(fake.channels).toHaveLength(1);
    expect(fake.client.realtime.connect).toHaveBeenCalledTimes(1);
    stop();
  });
});

// JOIN 뒤에도 SDK 는 하트비트(setAuth() → accessToken 콜백)와 인증 이벤트(setAuth(token))로 소켓 토큰을 바꾸고
// 가입한 채널에 access_token 을 보낸다. 다른 탭의 서버 로그인은 이벤트 없이 쿠키(세션)만 바꿀 수 있다.
describe('openMemberChannel — 가입한 채널의 토큰 변경', () => {
  beforeEach(() => {
    fake = createFakeRealtimeClient({ sessionUser: () => sessionUser, tokenFor: (id) => fakeJwt(id) });
    fake.open();
  });

  async function joined() {
    const stop = start();
    await flush();
    const [channel] = fake.channels;
    expect(channel.state).toBe('joined');
    expect(channel.joinedToken).toBe(fakeJwt(U1));
    return { stop, channel };
  }

  it('하트비트의 setAuth() 가 다른 회원의 세션 토큰을 받으면 그 채널에 보내지 않고 기록을 지우고 채널을 떠난다', async () => {
    const { channel } = await joined();
    sessionUser = 'user-2';
    await fake.client.realtime.setAuth();
    await flush();
    expect(channel.pushes).toEqual([]);
    expect(getConfirmedProfileUserId()).toBeNull();
    expect(fake.client.removeChannel).toHaveBeenCalledWith(channel);
    expect(activeWatches.count).toBe(0);
  });

  it('인증 이벤트의 setAuth(token) 이 다른 회원의 토큰이면 같은 호출 안에서 기록을 지우고 보내지 않는다', async () => {
    const { channel } = await joined();
    void fake.client.realtime.setAuth(fakeJwt('user-2'));
    // await 없이 확인한다. 실제 SDK 는 토큰을 받으면 await 없이 보낸다.
    expect(getConfirmedProfileUserId()).toBeNull();
    expect(channel.state).toBe('leaving');
    expect(channel.pushes).toEqual([]);
    await flush();
    expect(channel.pushes).toEqual([]);
  });

  it('같은 회원의 새 토큰(갱신)은 그대로 보내고 기록을 둔다', async () => {
    const { stop, channel } = await joined();
    await fake.client.realtime.setAuth(fakeJwt(U1, 2));
    expect(channel.pushes).toEqual([{ event: 'access_token', token: fakeJwt(U1, 2) }]);
    expect(getConfirmedProfileUserId()).toBe(U1);
    stop();
  });

  it('회원이 없는 토큰(익명 키)은 다른 회원으로 보지 않아 기록을 지우지 않는다', async () => {
    const { stop } = await joined();
    sessionUser = null;
    await fake.client.realtime.setAuth();
    expect(getConfirmedProfileUserId()).toBe(U1);
    stop();
  });

  it('마지막 회원 채널이 멈추면 setAuth 와 accessToken 콜백을 원래대로 돌린다', async () => {
    const originalCallback = fake.client.realtime.accessToken;
    const first = await joined();
    const second = start();
    await flush();
    expect(fake.client.realtime.setAuth).not.toBe(fake.setAuth);
    first.stop();
    expect(fake.client.realtime.setAuth).not.toBe(fake.setAuth);
    second();
    expect(fake.client.realtime.setAuth).toBe(fake.setAuth);
    expect(fake.client.realtime.accessToken).toBe(originalCallback);
  });
});
