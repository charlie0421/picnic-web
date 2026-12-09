'use client';

import { injectSpeedInsights } from '@vercel/speed-insights';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { SUPPORTED_LANGUAGES } from '@/config/settings';

const PUBLIC_HOSTS = new Set(['www.picnic.fan', 'picnic.fan']);
const PUBLIC_LANGUAGES = new Set<string>(SUPPORTED_LANGUAGES);

let tracker: ReturnType<typeof injectSpeedInsights> = null;

function getPublicRoute(pathname: string) {
  const match = /^\/([a-z-]+)\/(vote|rewards)(?:\/([0-9]+))?\/?$/.exec(pathname);
  if (!match) return null;

  const [, language, page, id] = match;
  if (!PUBLIC_LANGUAGES.has(language)) return null;
  if (id && (!Number.isSafeInteger(Number(id)) || Number(id) < 1)) return null;

  return `/[lang]/${page}${id ? '/[id]' : ''}`;
}

export function filterPublicSpeedInsightsEvent<T extends { url: string }>(
  event: T,
): T | null {
  let url: URL;
  try {
    url = new URL(event.url);
  } catch {
    return null;
  }

  if (
    url.protocol !== 'https:' ||
    !PUBLIC_HOSTS.has(url.hostname) ||
    url.port ||
    url.username ||
    url.password
  ) {
    return null;
  }

  if (!getPublicRoute(url.pathname) || url.searchParams.getAll('status').includes('admin')) return null;

  return {
    ...event,
    url: `${url.origin}${url.pathname.replace(/\/$/, '')}`,
  };
}

export default function PublicSpeedInsights() {
  const pathname = usePathname();

  useEffect(() => {
    const route = pathname && getPublicRoute(pathname);
    if (!route) return;

    // The script persists across layouts. Keep its route setter across remounts.
    if (tracker) {
      tracker.setRoute(route);
      return;
    }

    // Buffered document timings can predate a client-side route change.
    const entry = performance.getEntriesByType?.('navigation')[0];
    if (!entry || !filterPublicSpeedInsightsEvent({ url: entry.name })) return;

    tracker = injectSpeedInsights(
      {
        framework: 'next',
        route,
        sampleRate: 0.1,
        beforeSend: filterPublicSpeedInsightsEvent,
        basePath: process.env.NEXT_PUBLIC_VERCEL_OBSERVABILITY_BASEPATH,
      },
      process.env.NEXT_PUBLIC_VERCEL_OBSERVABILITY_CLIENT_CONFIG,
    );
  }, [pathname]);

  return null;
}
