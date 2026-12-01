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
    ['/k%6f', '/ko/charts'], ['/KO', '/ko/charts'], ['/zh', '/zh-cn/charts'], ['/zh-Hant', '/zh-tw/charts'], ['/jp/', '/ja/charts'], ['/%E0%A4%A', '/%E0%A4%A'],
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

  it.each(['CHART.PICNIC.FAN', 'chart.picnic.fan:443', 'Chart.Picnic.Fan:3000'])('knows itself as %s', async (host) => {
    expect((await middleware(request('/ko', 'GET', host))).headers.get('location')).toBe('https://www.picnic.fan/ko/charts');
  });

  it.each(['POST', 'PUT', 'DELETE'].flatMap((method) => ['/', '/ko', '/ko/charts/business'].map((address) => [method, address])))('does not relay a %s body to the main site (%s)', async (method, address) => {
    const res = await middleware(request(address, method));
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD');
    expect(res.headers.has('location')).toBe(false);
  });

  it.each(['www.picnic.fan', 'preview.picnic.fan', 'chart.picnic.fan.evil.test', 'localhost:3000'])('does not touch %s', async (host) => {
    const res = await middleware(request('/ko/charts', 'GET', host));
    expect(res.headers.get('location')).toBeNull();
  });
});

// The redirects of next.config.js run before the middleware and for every method. Those for the first
// page and the language pages would take the chart host to the vote list, and a redirect to another
// host there would relay a body. They leave the chart host to the middleware.
describe('chart hostname in next.config.js', () => {
  type Rule = { source: string; destination: string; has?: { type: string; value: string }[]; missing?: { type: string; value: string }[] };
  const rules = async () => (createRequire(import.meta.url)(path.join(process.cwd(), 'next.config.js')) as { redirects: () => Promise<Rule[]> }).redirects();
  const applies = (rule: Rule, hostname: string) => {
    const matches = (item: { type: string; value: string }) => item.type === 'host' && new RegExp(`^${item.value}$`).test(hostname);
    return (rule.has ?? []).every(matches) && !(rule.missing ?? []).some(matches);
  };

  it.each(['/', `/:lang(${SUPPORTED_LANGUAGES.join('|')})`])('leaves %s of the chart host to the middleware, and no other host', async (source) => {
    const found = (await rules()).filter((rule) => rule.source === source);
    expect(found).toHaveLength(1);
    expect(applies(found[0], 'chart.picnic.fan')).toBe(false);
    for (const host of ['www.picnic.fan', 'picnic.fan', 'preview.picnic.fan', 'localhost', 'chartXpicnic.fan', 'chart.picnic.fan.evil.test', 'chart-md.picnic.fan']) expect(applies(found[0], host)).toBe(true);
  });

  it('never redirects to another host', async () => {
    for (const rule of await rules()) expect(rule.destination).toMatch(/^\/(?!\/)/);
  });
});
