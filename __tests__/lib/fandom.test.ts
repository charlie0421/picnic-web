import { describe, expect, it } from 'vitest';
import { fandomParams, parseFandomReport, parseSubjects } from '@/lib/charts/fandom';
describe('artist report boundary', () => {
    it('treats search strings as text and rejects unbounded and ambiguous requests', () => {
        expect(fandomParams(new URLSearchParams({ q: '  벨라  ' }))).toMatchObject({
            type: 'search',
            query: '벨라',
        });
        expect(fandomParams(new URLSearchParams('q=a&q=b'))).toBeNull();
        expect(fandomParams(new URLSearchParams({ entity: 'group', id: '0' }))).toBeNull();
        expect(fandomParams(new URLSearchParams({ q: 'abcd', admin: 'true' }))).toBeNull();
    });
    it('projects only completion counts from legacy advertising metrics', () => {
        const count = {status: 'available', value: 3};
        const report = parseFandomReport({status: 'ready', metrics: {
            viewers: count, watch_seconds: count, avg_watch_seconds: count, ad_conversion_pct: count,
        }});
        expect(report.metrics.viewers).toEqual(count);
        for (const key of ['watch_seconds', 'avg_watch_seconds', 'ad_conversion_pct']) {
            expect(report.metrics).not.toHaveProperty(key);
        }
    });
    it('accepts the combined country of small markets and nothing similar', () => {
        const query = (country: string) => fandomParams(new URLSearchParams({ id: '1', entity: 'artist', country }));
        expect(query('OTHER')).not.toBeNull();
        expect(query('OTHERS')).toBeNull();
        expect(query('other')).toBeNull();
    });
    it('keeps the separate public advertising week and rejects a mismatched window', () => {
        const raw = {
            status: 'ready',
            activity_basis: 'assigned_campaign_activity_not_rolling_fandom',
            activity_period: { start: '2026-11-16', end: '2026-11-23', days: 7 },
        };
        expect(parseFandomReport(raw)).toMatchObject({
            activity_basis: raw.activity_basis,
            activity_period: raw.activity_period,
        });
        expect(() =>
            parseFandomReport({ ...raw, activity_period: { ...raw.activity_period, start: '2026-11-15' } }),
        ).toThrow();
    });
    it('only forwards catalog fields and rejects hidden numeric values', () => {
        const subject = { id: '3', entity: 'artist', name: { ko: '린' }, group_name: null };
        expect(parseSubjects([{ ...subject, user_id: 'should never pass' }])).toEqual([subject]);
        expect(() =>
            parseFandomReport({
                status: 'ready',
                subject,
                metrics: { voters: { status: 'suppressed', value: 1 } },
            }),
        ).toThrow();
    });
});
