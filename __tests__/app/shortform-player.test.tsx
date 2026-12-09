import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ShortformPlayer from '@/app/(bare)/ads/shortform/player/page';

const { client } = vi.hoisted(() => ({
    client: { auth: {
        getSession: vi.fn(async () => ({ data: { session: { access_token: 'test-session' } } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe() {} } } })),
    } },
}));
vi.mock('@/lib/supabase/client', () => ({ createBrowserSupabaseClient: () => client }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ back() {} }) }));
vi.mock('@/components/client/HlsVideo', async () => {
    const { forwardRef } = await import('react');
    return { default: forwardRef<HTMLVideoElement>((_, ref) => <video ref={ref} aria-label="test ad" />) };
});

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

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
