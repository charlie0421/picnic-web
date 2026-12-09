import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
type Pilot = typeof import('@/components/client/analytics/PublicSpeedInsights');
type Layout = typeof import('@/app/[lang]/(main)/layout');

let PublicSpeedInsights: Pilot['default'];
let filterPublicSpeedInsightsEvent: Pilot['filterPublicSpeedInsightsEvent'];
let MainLayout: Layout['default'];

const { usePathname, inject, setRoute } = vi.hoisted(() => ({
  usePathname: vi.fn(),
  inject: vi.fn<typeof import('@vercel/speed-insights')['injectSpeedInsights']>(),
  setRoute: vi.fn(),
}));

vi.mock('@/components/layouts/MainLayoutClient', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('next/navigation', () => ({ usePathname }));
vi.mock('@vercel/speed-insights', () => ({ injectSpeedInsights: inject }));

beforeEach(async () => {
  vi.resetModules();
  ({ default: PublicSpeedInsights, filterPublicSpeedInsightsEvent } =
    await import('@/components/client/analytics/PublicSpeedInsights'));
  ({ default: MainLayout } = await import('@/app/[lang]/(main)/layout'));
  vi.clearAllMocks();
  inject.mockReturnValue({ setRoute });
  setDocumentEntry('https://www.picnic.fan/ko/vote');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function setDocumentEntry(url: string | undefined) {
  const now = performance.now.bind(performance);
  vi.stubGlobal('performance', {
    now,
    getEntriesByType: vi.fn(() => url ? [{ name: url }] : []),
  });
}

describe('PublicSpeedInsights', () => {
  it.each(['/ko/vote', '/en/vote/101', '/vi/rewards', '/zh-cn/rewards/42/'])(
    'samples visits to %s at 10%',
    (pathname) => {
      usePathname.mockReturnValue(pathname);

      render(<PublicSpeedInsights />);

      expect(inject.mock.calls[0]?.[0]).toMatchObject({
        sampleRate: 0.1,
        framework: 'next',
        beforeSend: filterPublicSpeedInsightsEvent,
      });
    },
  );

  it.each(['/ko/mypage/votes', '/en/notice', '/ko/vote/123/results', '/xx/rewards', null])(
    'skips SDK initialization on %s',
    (pathname) => {
      usePathname.mockReturnValue(pathname);

      render(<PublicSpeedInsights />);

      expect(inject).not.toHaveBeenCalled();
    },
  );
});

describe('document entry', () => {
  it.each(['https://www.picnic.fan/ko/notice', undefined])(
    'keeps the SDK off after entering elsewhere (%s)',
    (entry) => {
      setDocumentEntry(entry);
      usePathname.mockReturnValue('/ko/notice');
      const { rerender } = render(<PublicSpeedInsights />);

      usePathname.mockReturnValue('/ko/vote');
      rerender(<PublicSpeedInsights />);

      expect(inject).not.toHaveBeenCalled();
    },
  );

  it('reuses the script and updates route attribution after a layout remount', () => {
    usePathname.mockReturnValue('/ko/vote');
    const firstMount = render(<PublicSpeedInsights />);
    expect(inject).toHaveBeenCalledTimes(1);
    expect(inject.mock.calls[0]?.[0]?.route).toBe('/[lang]/vote');

    usePathname.mockReturnValue('/ko/notice');
    firstMount.rerender(<PublicSpeedInsights />);
    expect(setRoute).not.toHaveBeenCalled();
    firstMount.unmount();

    usePathname.mockReturnValue('/vi/rewards/42');
    render(<PublicSpeedInsights />);
    expect(inject).toHaveBeenCalledTimes(1);
    expect(setRoute).toHaveBeenCalledWith('/[lang]/rewards/[id]');
  });

  it('uses the Vercel build configuration for first-party intake', () => {
    vi.stubEnv('NEXT_PUBLIC_VERCEL_OBSERVABILITY_BASEPATH', '/_private');
    const config = '{"speedInsights":{"scriptSrc":"/pilot/script.js","endpoint":"/pilot/vitals"}}';
    vi.stubEnv('NEXT_PUBLIC_VERCEL_OBSERVABILITY_CLIENT_CONFIG', config);
    usePathname.mockReturnValue('/ko/vote');

    render(<PublicSpeedInsights />);

    expect(inject).toHaveBeenCalledWith(expect.objectContaining({
      basePath: '/_private',
      route: '/[lang]/vote',
      sampleRate: 0.1,
    }), config);
  });
});

describe('filterPublicSpeedInsightsEvent', () => {
  it.each([
    ['https://www.picnic.fan/ko/vote?status=ongoing', '/ko/vote'],
    ['https://www.picnic.fan/en/vote/101?token=test#dialog', '/en/vote/101'],
    ['https://picnic.fan/vi/rewards', '/vi/rewards'],
    ['https://www.picnic.fan/zh-cn/rewards/42/#section', '/zh-cn/rewards/42'],
  ])('accepts public navigation %s and removes query and fragment', (url, path) => {
    const event = { type: 'vital' as const, url, route: '/stale-route' };

    expect(filterPublicSpeedInsightsEvent(event)).toEqual({
      ...event,
      url: new URL(path, url).href,
    });
  });

  it.each([
    'https://www.picnic.fan/ko/vote?status=admin',
    'https://www.picnic.fan/ko/vote?status=ongoing&status=%61dmin',
    'https://www.picnic.fan/ko/mypage',
    'https://www.picnic.fan/en/auth/callback?code=example',
    'https://www.picnic.fan/en/vote/12%2Fprivate',
    'https://www.picnic.fan/en/rewards/not-an-id',
    'https://www.picnic.fan/en/vote/123/private',
    'https://www.picnic.fan/xx/rewards',
    'https://picnic-web-preview.vercel.app/ko/vote',
    'https://www.picnic.fan.example/ko/vote',
    'http://www.picnic.fan/ko/vote',
    'https://user:pass@www.picnic.fan/ko/vote',
    'https://www.picnic.fan:8080/ko/vote',
    '/ko/vote',
  ])('drops unapproved URL %s, regardless of the SDK route', (url) => {
    expect(filterPublicSpeedInsightsEvent({ type: 'vital', url, route: '/[lang]/vote' })).toBeNull();
  });
});

describe('main layout deployment gate', () => {
  it.each(['production', 'preview', undefined])('mounts metrics only in production (%s)', async (stage) => {
    vi.stubEnv('VERCEL_ENV', stage);
    usePathname.mockReturnValue('/ko/vote');

    render(await MainLayout({ children: null, params: Promise.resolve({ lang: 'ko' }) }));

    expect(inject).toHaveBeenCalledTimes(stage === 'production' ? 1 : 0);
  });
});
