// @vitest-environment node
import fs from 'fs';
import path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { SUPPORTED_LANGUAGES } from '@/config/settings';
import { getLanguageTag } from '@/app/[lang]/utils/metadata-utils';

// The addresses are read when the modules load. Another value in the shell must not decide the result.
vi.hoisted(() => { vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://www.picnic.fan'); });
vi.mock('@/lib/i18n/server', () => ({ getTranslations: async () => (key: string) => key }));
vi.mock('@/components/charts/ChartDashboard', () => ({ default: () => null }));
vi.mock('@/components/charts/FandomExplorer', () => ({ default: () => null }));
vi.mock('@/components/charts/BusinessInquiryForm', () => ({ default: () => null }));

import { generateMetadata as charts } from '@/app/[lang]/(main)/charts/page';
import { generateMetadata as business } from '@/app/(business)/[lang]/charts/business/page';
import { generateMetadata as artists } from '@/app/(business)/[lang]/charts/artists/page';

const SITE = 'https://www.picnic.fan';
afterAll(() => { vi.unstubAllEnvs(); });
const params = (lang: string) => ({ params: Promise.resolve({ lang }) });

describe('the chart pages name an address that this site answers', () => {
  it.each(SUPPORTED_LANGUAGES)('%s', async (lang) => {
    expect((await charts(params(lang))).alternates?.canonical).toBe(`${SITE}/${lang}/charts`);
    expect((await business(params(lang))).alternates?.canonical).toBe(`${SITE}/${lang}/charts/business`);
    expect((await artists(params(lang))).alternates?.canonical).toBe(`${SITE}/${lang}/charts/artists`);
  });

  it('every language version and the share address are on the same site', async () => {
    for (const [page, suffix] of [[charts, ''], [business, '/business']] as const) {
      const metadata = await page(params('ko'));
      expect(metadata.openGraph?.url).toBe(`${SITE}/ko/charts${suffix}`);
      expect(metadata.alternates?.languages).toEqual(Object.fromEntries(SUPPORTED_LANGUAGES.map((lang) => [getLanguageTag(lang), `${SITE}/${lang}/charts${suffix}`])));
    }
  });

  it('no page or component of the charts writes another host', () => {
    const files = ['app/(business)', 'app/[lang]/(main)/charts', 'components/charts'].flatMap((dir) =>
      (fs.readdirSync(path.join(process.cwd(), dir), { recursive: true }) as string[]).map((file) => path.join(dir, file)).filter((file) => /\.tsx?$/.test(file)));
    expect(files.length).toBeGreaterThan(5);
    expect(files.filter((file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8').includes('chart.picnic.fan'))).toEqual([]);
  });
});
