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
