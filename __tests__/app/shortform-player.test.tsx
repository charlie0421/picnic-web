import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ShortformPlayer from '@/app/(bare)/ads/shortform/player/page';

const { client, auth } = vi.hoisted(() => {
    // 세션은 사용자를 담는다: 페이지는 광고를 발급받은 사용자의 세션일 때만 보상·연결 요청을 보낸다.
    const auth: { current: { access_token: string; user: { id: string } } | null } = {
        current: { access_token: 'test-session', user: { id: 'user-a' } },
    };
    return {
        auth,
        client: { auth: {
            getSession: vi.fn(async () => ({ data: { session: auth.current } })),
            onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe() {} } } })),
        } },
    };
});
vi.mock('@/lib/supabase/client', () => ({ createBrowserSupabaseClient: () => client }));

// PICNIC-3353: 발급 전에 발급에 쓸 토큰으로 동의 상태를 읽는다. 토큰마다 그 사용자의 상태를 돌려준다.
const agreement = vi.hoisted(() => ({
    rpc: vi.fn(),
    redirect: vi.fn(() => true),
    // 토큰 → 상태 응답. 없으면 동의 완료.
    states: {} as Record<string, { data: unknown; error: unknown }>,
}));
const completeFor = (userId: string) => ({
    data: { user_id: userId, agreed: true, terms: '2026-12-01T00:00:00Z', privacy: '2026-12-01T00:00:00Z' },
    error: null,
});
vi.mock('@/lib/required-agreement/browser-transport', () => ({
    browserAgreementTransport: { rpc: agreement.rpc },
}));
vi.mock('@/lib/required-agreement/handle-required-agreement', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/required-agreement/handle-required-agreement')>()),
    redirectToRequiredAgreement: agreement.redirect,
}));
beforeEach(() => {
    agreement.states = {};
    agreement.redirect.mockClear();
    agreement.rpc.mockReset().mockImplementation(async (_name: string, _params: unknown, token: string) =>
        agreement.states[token] ?? completeFor(token === 'test-session' ? 'user-a' : token.replace('token-', 'user-')),
    );
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ back() {} }) }));
vi.mock('@/components/client/HlsVideo', async () => {
    const { forwardRef } = await import('react');
    return { default: forwardRef<HTMLVideoElement>((_, ref) => <video ref={ref} aria-label="test ad" />) };
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    auth.current = { access_token: 'test-session', user: { id: 'user-a' } };
});

it('pays the view reward without offering or transmitting playback analytics', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.test');
    const request = vi.fn(async (url: RequestInfo | URL) => {
        if (String(url).endsWith('/ad-shortform-issue')) return Response.json({
            impression_id: '12345678-1234-4234-8234-123456789abc',
            ad: { id: 'ad1', video_url: 'about:blank', rewards: { view: 2, more: 0 } },
            tokens: { view_token: 'view-token', more_token: 'more-token' },
        });
        return Response.json({});
    });
    vi.stubGlobal('fetch', request);
    render(<ShortformPlayer />);
    const video = await screen.findByLabelText('test ad');
    expect(screen.queryByRole('checkbox', { name: /재생 시간/ })).not.toBeInTheDocument();
    fireEvent.timeUpdate(video);
    fireEvent.pause(video);
    fireEvent.click(screen.getByRole('button', { name: /시청 완료 보상 받기/ }));
    await waitFor(() => expect(request).toHaveBeenCalledWith(
        expect.stringContaining('/callback-ad-shortform-view'),
        expect.objectContaining({ body: JSON.stringify({ token: 'view-token' }) }),
    ));
    await act(async () => { fireEvent.ended(video); });
    expect(request.mock.calls.some(([url]) => String(url).includes('record_kpop_playback'))).toBe(false);
});

// PICNIC-3353 D12: 이 페이지는 확인 기록이 없는 bare 레이아웃이다. 광고를 발급받은 사용자에게 고정한다.
describe('광고를 발급받은 사용자에게 고정된 요청', () => {
    const A = { access_token: 'token-a', user: { id: 'user-a' } };
    const B = { access_token: 'token-b', user: { id: 'user-b' } };
    const DESTINATION = 'https://shop.example/checkout';
    const CLICK = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    let request: ReturnType<typeof vi.fn>;
    let target: { opener: unknown; closed: boolean; location: { replace: ReturnType<typeof vi.fn> } };

    const sent = (part: string) => request.mock.calls.filter(([url]) => String(url).includes(part));
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    beforeEach(() => {
        vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.test');
        vi.stubEnv('NEXT_PUBLIC_KPOP_CHECKOUT_ORIGINS', 'https://shop.example');
        request = vi.fn(async (url: RequestInfo | URL) => {
            if (String(url).endsWith('/ad-shortform-issue')) return Response.json({
                impression_id: '12345678-1234-4234-8234-123456789abc',
                ad: { id: 'ad1', video_url: 'about:blank', cta_url: DESTINATION, rewards: { view: 2, more: 3 } },
                tokens: { view_token: 'view-token', more_token: 'more-token' },
            });
            if (String(url).includes('issue_kpop_campaign_click')) return Response.json(CLICK);
            return Response.json({});
        });
        vi.stubGlobal('fetch', request);
        target = { opener: {}, closed: false, location: { replace: vi.fn() } };
        vi.spyOn(window, 'open').mockImplementation(() => target as unknown as Window);
    });

    async function issueFor(session: typeof A) {
        auth.current = session;
        render(<ShortformPlayer />);
        await screen.findByLabelText('test ad');
        const [, init] = sent('/ad-shortform-issue')[0];
        expect(new Headers((init as RequestInit).headers).get('Authorization')).toBe(`Bearer ${session.access_token}`);
        // 동의 상태도 같은 토큰으로 읽었다.
        expect(agreement.rpc).toHaveBeenCalledWith('get_required_agreement_status', {}, session.access_token);
    }

    async function useEverything() {
        fireEvent.click(screen.getByRole('button', { name: /시청 완료 보상 받기/ }));
        await settle();
        fireEvent.click(screen.getByRole('button', { name: /복귀 보상 받기/ }));
        await settle();
        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', { name: /더보기 이동/ }));
        await settle();
    }

    const authOf = (part: string) => sent(part).map(([, init]) =>
        new Headers((init as RequestInit).headers).get('Authorization'));

    it('발급 뒤 세션이 다른 사용자면 보상·연결 요청을 보내지 않고, 목적지는 연결 없이 연다', async () => {
        await issueFor(A);
        auth.current = B;
        await useEverything();
        expect(sent('/callback-ad-shortform-view')).toHaveLength(0);
        expect(sent('/callback-ad-shortform-more')).toHaveLength(0);
        expect(sent('issue_kpop_campaign_click')).toHaveLength(0);
        expect(target.location.replace).toHaveBeenCalledWith(DESTINATION);
    });

    it('발급받은 사용자의 세션이면 각 요청을 그 토큰으로 한 번씩 보낸다', async () => {
        await issueFor(A);
        await useEverything();
        expect(authOf('/callback-ad-shortform-view')).toEqual(['Bearer token-a']);
        expect(authOf('/callback-ad-shortform-more')).toEqual(['Bearer token-a']);
        expect(authOf('issue_kpop_campaign_click')).toEqual(['Bearer token-a']);
        expect(target.location.replace).toHaveBeenCalledWith(`${DESTINATION}#picnic_click=${CLICK}`);
    });

    it('부를 때 세션이 없으면 아무것도 보내지 않는다', async () => {
        await issueFor(A);
        auth.current = null;
        await useEverything();
        expect(sent('/callback-ad-shortform-view')).toHaveLength(0);
        expect(sent('/callback-ad-shortform-more')).toHaveLength(0);
        expect(sent('issue_kpop_campaign_click')).toHaveLength(0);
        expect(target.location.replace).toHaveBeenCalledWith(DESTINATION);
    });
});

// PICNIC-3353 B1: 발급 직전에 그 토큰으로 동의 상태를 읽고, 동의를 마친 같은 사용자일 때만 같은 토큰으로 발급한다.
describe('광고 발급 전 동의 확인', () => {
    const A = { access_token: 'token-a', user: { id: 'user-a' } };
    const B = { access_token: 'token-b', user: { id: 'user-b' } };
    let request: ReturnType<typeof vi.fn>;
    const issued = () => request.mock.calls.filter(([url]) => String(url).endsWith('/ad-shortform-issue'));
    const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });

    beforeEach(() => {
        vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.test');
        request = vi.fn(async (url: RequestInfo | URL) => {
            if (String(url).endsWith('/ad-shortform-issue')) return Response.json({
                impression_id: '12345678-1234-4234-8234-123456789abc',
                ad: { id: 'ad1', video_url: 'about:blank', rewards: { view: 2, more: 0 } },
                tokens: { view_token: 'view-token', more_token: 'more-token' },
            });
            return Response.json({});
        });
        vi.stubGlobal('fetch', request);
    });

    it('동의를 마쳤으면 상태를 읽은 토큰과 같은 토큰으로 한 번 발급한다', async () => {
        auth.current = A;
        render(<ShortformPlayer />);
        await screen.findByLabelText('test ad');
        expect(agreement.rpc).toHaveBeenCalledTimes(1);
        expect(agreement.rpc.mock.calls[0][2]).toBe('token-a');
        expect(issued()).toHaveLength(1);
        expect(new Headers((issued()[0][1] as RequestInit).headers).get('Authorization')).toBe('Bearer token-a');
    });

    it('동의 전 회원이면 발급하지 않고 동의 화면으로 보내며 광고를 보이지 않는다', async () => {
        auth.current = B;
        agreement.states['token-b'] = { data: { user_id: 'user-b', agreed: false, terms: null, privacy: null }, error: null };
        render(<ShortformPlayer />);
        await settle();
        expect(issued()).toHaveLength(0);
        expect(agreement.redirect).toHaveBeenCalledTimes(1);
        expect(screen.queryByLabelText('test ad')).toBeNull();
        expect(screen.getByText('광고가 없습니다.')).toBeInTheDocument();
    });

    it('상태 조회가 권한 거절(FORBIDDEN)이면 발급하지 않고 동의 화면으로 보낸다', async () => {
        auth.current = B;
        agreement.states['token-b'] = { data: null, error: { code: '42501', message: 'permission denied' } };
        render(<ShortformPlayer />);
        await settle();
        expect(issued()).toHaveLength(0);
        expect(agreement.redirect).toHaveBeenCalledTimes(1);
    });

    it('상태를 읽지 못하면 발급하지 않고 광고 없음으로 둔다(오류는 한 번 기록)', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        auth.current = A;
        agreement.states['token-a'] = { data: null, error: { message: 'FetchError: offline', code: '' } };
        render(<ShortformPlayer />);
        await settle();
        expect(issued()).toHaveLength(0);
        expect(agreement.redirect).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalledTimes(1);
        expect(screen.getByText('광고가 없습니다.')).toBeInTheDocument();
    });

    it('상태가 다른 사용자의 것이면 발급하지 않는다', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        auth.current = A;
        agreement.states['token-a'] = completeFor('user-b');
        render(<ShortformPlayer />);
        await settle();
        expect(issued()).toHaveLength(0);
    });

    it('세션이 없으면 상태를 읽지도 발급하지도 않는다', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        auth.current = null;
        render(<ShortformPlayer />);
        await settle();
        expect(agreement.rpc).not.toHaveBeenCalled();
        expect(issued()).toHaveLength(0);
        expect(error).toHaveBeenCalledTimes(1);
    });
});
