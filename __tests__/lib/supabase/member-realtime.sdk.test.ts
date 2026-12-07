/**
 * PICNIC-3353 D12: 설치된 실제 RealtimeClient(@supabase/realtime-js, phoenix)로 openMemberChannel 을 확인한다.
 * 가짜 WebSocket 이 소켓에 쓴 프레임을 본다. JOIN 뒤 하트비트(setAuth() → accessToken 콜백)나 인증 이벤트
 * (setAuth(token))가 다른 회원의 토큰을 받아도 그 토큰이 회원 채널에 실리지 않아야 한다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RealtimeClient } from '@supabase/realtime-js';
import { openMemberChannel } from '@/lib/supabase/member-realtime';
import {
  clearProfileConfirmation,
  getConfirmedProfileUserId,
  markProfileConfirmed,
} from '@/lib/supabase/auth-store-profile-confirmation';
import { fakeJwt } from '../../helpers/fake-realtime-client';

const U1 = 'user-1';
const U2 = 'user-2';
const HEARTBEAT_MS = 60_000;

type Frame = { joinRef: string | null; ref: string | null; topic: string; event: string; payload: any };

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  /** 참이면 close() 가 닫는 중(readyState 2)에 머문다. finishClose() 를 불러야 닫힌다. */
  static deferClose = false;
  readyState = 0;
  binaryType = 'arraybuffer';
  frames: Frame[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: string) {
    const parsed = JSON.parse(data);
    this.frames.push(
      Array.isArray(parsed)
        ? { joinRef: parsed[0], ref: parsed[1], topic: parsed[2], event: parsed[3], payload: parsed[4] }
        : { joinRef: parsed.join_ref ?? null, ref: parsed.ref, topic: parsed.topic, event: parsed.event, payload: parsed.payload },
    );
  }
  close() {
    if (FakeWebSocket.deferClose) {
      this.readyState = 2;
      return;
    }
    this.finishClose();
  }
  finishClose() {
    this.readyState = 3;
    this.onclose?.({ code: 1000, wasClean: true });
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  /** JOIN 에 ok 로 답한다. */
  acceptJoin(topic: string) {
    const join = this.frames.find((frame) => frame.topic === topic && frame.event === 'phx_join');
    if (!join) throw new Error(`no join for ${topic}`);
    this.onmessage?.({
      data: JSON.stringify([join.joinRef, join.ref, topic, 'phx_reply', { status: 'ok', response: {} }]),
    });
  }
}

let sessionUser: string | null = U1;
// 세션 토큰. 갱신을 시험할 때 바꾼다.
let tokenOf = (id: string) => fakeJwt(id);
let realtime: RealtimeClient;

function makeClient() {
  realtime = new RealtimeClient('ws://realtime.test/socket', {
    transport: FakeWebSocket as any,
    params: { apikey: 'anon-key' },
    heartbeatIntervalMs: HEARTBEAT_MS,
    // supabase-js 의 _getAccessToken 처럼 지금 세션(쿠키)의 토큰을, 없으면 익명 키를 준다.
    accessToken: async () => (sessionUser ? tokenOf(sessionUser) : 'anon-key'),
  });
  return {
    auth: {
      getSession: async () => ({
        data: { session: sessionUser ? { user: { id: sessionUser }, access_token: tokenOf(sessionUser) } : null },
      }),
    },
    realtime,
    channel: (name: string) => realtime.channel(name),
    removeChannel: (channel: any) => realtime.removeChannel(channel),
  };
}

const memberTopic = () => realtime.getChannels()[0]?.topic as string;
const socket = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
const tokenFrames = (topic: string) =>
  socket().frames.filter((frame) => frame.topic === topic && frame.event === 'access_token');

async function joinMember() {
  const client = makeClient();
  const stop = openMemberChannel(client as any, { userId: U1, topic: 'qna_thread_list', bind: (channel) => channel });
  await vi.advanceTimersByTimeAsync(0);
  socket().open();
  await vi.advanceTimersByTimeAsync(300);
  const topic = memberTopic();
  expect(topic).toMatch(/qna_thread_list:/);
  const join = socket().frames.find((frame) => frame.topic === topic && frame.event === 'phx_join');
  expect(join?.payload.access_token).toBe(fakeJwt(U1));
  socket().acceptJoin(topic);
  expect(realtime.getChannels()[0].state).toBe('joined');
  return { stop, topic };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.instances = [];
  FakeWebSocket.deferClose = false;
  sessionUser = U1;
  tokenOf = (id: string) => fakeJwt(id);
  clearProfileConfirmation();
  markProfileConfirmed(U1);
});

afterEach(() => {
  clearProfileConfirmation();
  realtime?.disconnect();
  vi.useRealTimers();
});

describe('openMemberChannel — 실제 RealtimeClient', () => {
  it('하트비트가 다른 회원의 세션 토큰을 받으면 그 토큰을 회원 채널에 보내지 않고 채널을 떠난다', async () => {
    const { topic } = await joinMember();
    sessionUser = U2;
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(socket().frames.some((frame) => frame.event === 'heartbeat')).toBe(true);
    expect(tokenFrames(topic)).toEqual([]);
    expect(socket().frames.some((frame) => frame.topic === topic && frame.event === 'phx_leave')).toBe(true);
    expect(getConfirmedProfileUserId()).toBeNull();
  });

  it('인증 이벤트의 setAuth(token) 이 다른 회원의 토큰이면 그 토큰을 회원 채널에 보내지 않는다', async () => {
    const { topic } = await joinMember();
    void realtime.setAuth(fakeJwt(U2));
    await vi.advanceTimersByTimeAsync(0);
    expect(tokenFrames(topic)).toEqual([]);
    expect(getConfirmedProfileUserId()).toBeNull();
  });

  it('연결 중에 앞선 구독이 정리돼 소켓이 닫는 중이면, 닫힌 뒤 다시 연결해 구독한다', async () => {
    const client = makeClient();
    const options = { userId: U1, topic: 'qna_thread_list', bind: (channel: any) => channel };
    const stopFirst = openMemberChannel(client as any, options);
    await vi.advanceTimersByTimeAsync(0);
    expect(realtime.isConnecting()).toBe(true);

    // 목록에서 곧바로 상세로 옮긴 경우. 앞선 구독이 자기가 연 빈 소켓을 닫는다.
    FakeWebSocket.deferClose = true;
    stopFirst();
    expect(realtime.isDisconnecting()).toBe(true);
    const stopSecond = openMemberChannel(client as any, options);
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWebSocket.instances).toHaveLength(1);

    FakeWebSocket.deferClose = false;
    FakeWebSocket.instances[0].finishClose();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    socket().open();
    await vi.advanceTimersByTimeAsync(300);
    const topic = memberTopic();
    expect(topic).toMatch(/qna_thread_list:/);
    const join = socket().frames.find((frame) => frame.topic === topic && frame.event === 'phx_join');
    expect(join?.payload.access_token).toBe(fakeJwt(U1));
    stopSecond();
  });

  // 세션은 소켓이 열린 뒤에 읽는다. 기다리기 전 토큰으로 JOIN 하거나 소켓 토큰을 되돌리지 않는다(F-B).
  it('연결하는 사이 세션 토큰이 갱신되면 phx_join 은 새 토큰을 싣고, 연결 뒤 옛 토큰을 싣는 프레임이 없다', async () => {
    let version = 1;
    tokenOf = (id: string) => fakeJwt(id, version, version * 1000);
    const oldToken = fakeJwt(U1, 1, 1000);
    const newToken = fakeJwt(U1, 2, 2000);
    const client = makeClient();
    const stop = openMemberChannel(client as any, { userId: U1, topic: 'qna_thread_list', bind: (channel) => channel });
    await vi.advanceTimersByTimeAsync(0);
    expect(realtime.isConnecting()).toBe(true);

    // 토큰 갱신. supabase-js 는 TOKEN_REFRESHED 에서 realtime.setAuth(새 토큰) 을 부른다.
    version = 2;
    await realtime.setAuth(newToken);
    socket().open();
    await vi.advanceTimersByTimeAsync(300);

    const topic = memberTopic();
    expect(topic).toMatch(/qna_thread_list:/);
    const join = socket().frames.find((frame) => frame.topic === topic && frame.event === 'phx_join');
    expect(join?.payload.access_token).toBe(newToken);
    expect(socket().frames.filter((frame) => frame.payload?.access_token === oldToken)).toEqual([]);
    expect(realtime.accessTokenValue).toBe(newToken);
    stop();
  });

  it('같은 회원의 새 토큰은 회원 채널에 보낸다', async () => {
    const { stop, topic } = await joinMember();
    await realtime.setAuth(fakeJwt(U1, 2));
    expect(tokenFrames(topic).map((frame) => frame.payload.access_token)).toEqual([fakeJwt(U1, 2)]);
    expect(getConfirmedProfileUserId()).toBe(U1);
    stop();
  });
});
