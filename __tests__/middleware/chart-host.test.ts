import { createRequire } from 'module';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { SUPPORTED_LANGUAGES } from '@/config/settings';
import { middleware } from '@/middleware';

function request(address: string, method = 'GET', host = 'chart.picnic.fan') {
  return new NextRequest(new URL(address, 'http://localhost:3000'), {
    headers: { host, 'accept-language': 'ko' }, method,
  });
}

describe('chart hostname', () => {
  it.each([
    ['/', '/charts'], ['/?country=ID', '/charts?country=ID'],
    ['/ko', '/ko/charts'], ['/zh-tw', '/zh-tw/charts'], ['/ko/', '/ko/charts'],
    ['/charts', '/charts'], ['/charts/business', '/charts/business'],
    ['/ko/charts', '/ko/charts'], ['/ko/charts?country=ID&days=30', '/ko/charts?country=ID&days=30'],
    ['/id/charts/business', '/id/charts/business'], ['/en/charts/artists?id=1&entity=artist', '/en/charts/artists?id=1&entity=artist'],
    ['/ko/mypage', '/ko/mypage'], ['/auth/callback?code=demo', '/auth/callback?code=demo'], ['/en/vote', '/en/vote'], ['/xx', '/xx'],
  ])('opens %s on the main site at %s', async (from, to) => {
    const res = await middleware(request(from));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://www.picnic.fan' + to);
    expect(res.headers.has('set-cookie')).toBe(false);
  });

  it('stays on the main site for a path that looks like another host', async () => {
    const res = await middleware(new NextRequest('http://localhost:3000//evil.example/ko', { headers: { host: 'chart.picnic.fan' } }));
    expect(new URL(res.headers.get('location')!).host).toBe('www.picnic.fan');
  });

  it.each(['POST', 'PUT', 'DELETE'])('does not relay a %s body to the main site', async (method) => {
    const res = await middleware(request('/ko/charts/business', method));
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD');
    expect(res.headers.has('location')).toBe(false);
  });

  it.each(['www.picnic.fan', 'preview.picnic.fan', 'chart.picnic.fan.evil.test', 'localhost:3000'])('does not touch %s', async (host) => {
    const res = await middleware(request('/ko/charts', 'GET', host));
    expect(res.headers.get('location')).toBeNull();
  });
});

// The redirects of next.config.js run before the middleware. Without rules for this host, its
// first page and its language pages go to the vote list.
describe('chart hostname in next.config.js', () => {
  type Rule = { source: string; destination: string; permanent: boolean; has?: { type: string; value: string }[] };
  const rules = async () => (createRequire(import.meta.url)(path.join(process.cwd(), 'next.config.js')) as { redirects: () => Promise<Rule[]> }).redirects();

  it('comes before the rules of the main site', async () => {
    const languages = SUPPORTED_LANGUAGES.join('|');
    const has = [{ type: 'host', value: 'chart\\.picnic\\.fan' }];
    expect((await rules()).slice(0, 2)).toEqual([
      { source: '/', has, destination: 'https://www.picnic.fan/charts', permanent: false },
      { source: `/:lang(${languages})`, has, destination: 'https://www.picnic.fan/:lang/charts', permanent: false },
    ]);
  });

  it('names the host exactly', async () => {
    const hosts = (await rules()).flatMap((rule) => rule.has ?? []).filter((item) => item.type === 'host').map((item) => new RegExp(`^${item.value}$`));
    expect(hosts.length).toBe(2);
    for (const host of hosts) {
      expect(host.test('chart.picnic.fan')).toBe(true);
      for (const other of ['www.picnic.fan', 'picnic.fan', 'chartXpicnic.fan', 'chart.picnic.fan.evil.test', 'chart-md.picnic.fan']) expect(host.test(other)).toBe(false);
    }
  });
});
