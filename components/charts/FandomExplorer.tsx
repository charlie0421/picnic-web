'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ArrowUpRight, ChevronLeft, Search, Radio, Users, CreditCard, Activity } from 'lucide-react';
import {
    fandomDetailHref,
    fandomParams,
    parseFandomReport,
    parseSubjects,
    type Subject,
    type FandomMetric,
    type FandomReport,
} from '@/lib/charts/fandom';
import type { ChartCell } from '@/lib/charts/contract';
import type { ChartCopy } from '@/lib/charts/copy';
import type { FandomCopy } from '@/lib/charts/fandom-copy';
import { PREVIEW_SHOWCASE } from '@/lib/charts/preview-showcase';
import {
    isRequiredAgreementResponse,
    redirectToRequiredAgreement,
} from '@/lib/required-agreement/handle-required-agreement';
import styles from './fandom.module.css';

type Props = { locale: string; chart: ChartCopy; copy: FandomCopy; preview: boolean };
type Campaign = FandomReport['campaigns'][number];
// agreement: 403 REQUIRED_AGREEMENT 인데 이 호스트에서 동의 화면으로 보낼 수 없었다.
type RequestState<T> = { key: string; data?: T; error?: number; agreement?: boolean };
const groups: {
    title: 'audience' | 'adAudience' | 'paidImpact';
    keys: FandomMetric[];
    icon: typeof Users;
}[] = [
    {
        title: 'audience',
        keys: ['fans', 'voters', 'votes', 'purchaser_voters', 'returning_pct'],
        icon: Users,
    },
    {
        title: 'adAudience',
        keys: ['viewers'],
        icon: Radio,
    },
    { title: 'paidImpact', keys: ['buyers', 'repeat_pct', 'paid_units'], icon: CreditCard },
];
const isoCountries =
    'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(
        ' ',
    );
function useProjection<T>(query: string, parse: (raw: unknown) => T, preview: boolean, delay = 0) {
    const [state, setState] = useState<RequestState<T>>({ key: '' });
    const [revision, setRevision] = useState(0);
    useEffect(() => {
        if (!query) return;
        let active = true;
        const controller = new AbortController();
        const refreshOnReturn = () => {
            setState({ key: '' });
            if (document.visibilityState === 'visible') setRevision((v) => v + 1);
        };
        document.addEventListener('visibilitychange', refreshOnReturn);
        const timer = setTimeout(async () => {
            try {
                const r = await fetch('/api/kpop-chart/fandom?' + query, {
                    signal: controller.signal,
                    cache: 'no-store',
                    credentials: 'same-origin',
                });
                if (!r.ok) {
                    // 필수 약관 동의 전(PICNIC-3353): 화면 판정이 없어 여기서 동의 화면으로 보낸다.
                    // 권한 없음 문구를 띄우거나 다시 요청하지 않는다. JSON 이 아닌 403 은 평소 경로다.
                    // 차트 호스트에서는 이동하지 못한다(동의 화면이 주 호스트에 있고 세션은 호스트 전용). 그때는 안내를 보인다.
                    const body = r.status === 403 ? await r.json().catch(() => undefined) : undefined;
                    if (active && document.visibilityState !== 'hidden') {
                        if (!isRequiredAgreementResponse(r.status, body)) setState({ key: query, error: r.status });
                        else if (!redirectToRequiredAgreement()) setState({ key: query, error: r.status, agreement: true });
                    }
                    return;
                }
                if (preview !== (r.headers.get('X-Picnic-Data') === 'synthetic'))
                    throw new Error('Data source mismatch');
                const data = parse(await r.json());
                if (active && document.visibilityState !== 'hidden') setState({ key: query, data });
            } catch {
                if (active && document.visibilityState !== 'hidden') setState({ key: query, error: 503 });
            }
        }, delay);
        return () => {
            active = false;
            clearTimeout(timer);
            controller.abort();
            document.removeEventListener('visibilitychange', refreshOnReturn);
        };
    }, [query, revision, parse, preview, delay]);
    return {
        data: state.key === query ? state.data : undefined,
        error: state.key === query ? state.error : undefined,
        agreement: state.key === query && !!state.agreement,
        retry: () => {
            setState({ key: '' });
            setRevision((v) => v + 1);
        },
    };
}
function campaignsFrom(value: unknown): Campaign[] {
    if (!Array.isArray(value)) throw new Error('Invalid campaign list');
    return parseFandomReport({ status: 'ready', campaigns: value }).campaigns;
}
function label(names: Record<string, string> | null | undefined, locale: string) {
    return names?.[locale] || names?.en || names?.ko || Object.values(names || {})[0] || '—';
}

export default function FandomExplorer({ locale, chart: c, copy: f, preview }: Props) {
    const params = useSearchParams();
    const router = useRouter(),
        path = usePathname();
    const query = params.toString();
    const parsed = fandomParams(new URLSearchParams(query));
    const selected = parsed?.type === 'report' ? parsed.filters : null;
    const [input, setInput] = useState('');
    const search = useProjection(
        input.trim() ? new URLSearchParams({ q: input.trim() }).toString() : '',
        parseSubjects,
        preview,
        220,
    );
    const company = selected?.scope === 'campaign';
    const campaigns = useProjection(
        company && selected
            ? new URLSearchParams({
                  campaigns: '1',
                  entity: selected.entity,
                  id: String(selected.id),
              }).toString()
            : '',
        campaignsFrom,
        preview,
    );
    const report = useProjection(
        selected && (!company || selected.campaign) ? query : '',
        parseFandomReport,
        preview,
    );
    const data = report.data;
    const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
    const regions = new Intl.DisplayNames([locale], { type: 'region' });
    const market = (code: string) =>
        code === 'ALL' ? c.allCountries : code === 'UNKNOWN' ? c.unknownCountry : code === 'OTHER' ? c.otherCountries : regions.of(code) || code;
    const cell = (v?: ChartCell, k?: FandomMetric) =>
        !v || v.status !== 'available' || v.value === null
            ? c[v?.status === 'suppressed' ? 'suppressed' : 'unavailable']
            : number.format(v.value) +
              (k?.endsWith('_pct') ? '%' : '');
    const metric = (key: FandomMetric) =>
        key === 'votes' || key === 'voters' || key === 'purchaser_voters' ? c[key] : f[key];
    const navigate = (changes: Record<string, string | null>) => {
        const next = new URLSearchParams(query);
        Object.entries(changes).forEach(([key, value]) => {
            if (value === null) next.delete(key);
            else next.set(key, value);
        });
        router.push(path + '?' + next, { scroll: false });
    };
    const rankedHref = (s: Subject) =>
        fandomDetailHref(
            locale,
            s,
            selected?.days || 30,
            selected?.country || 'ALL',
            s.entity === 'group' ? 'member_rollup' : 'direct',
        );
    const subject = data?.subject;
    const dates = data?.series ?? [];
    return (
        <div className={styles.page}>
            <div className={styles.container}>
                <a className={styles.back} href={'/' + locale + '/charts'}>
                    <ChevronLeft size={16} />
                    {c.title}
                </a>
                <header className={styles.header}>
                    <div>
                        <h1>{f.explore}</h1>
                        {preview && <p className={styles.sample}>{c.sampleBadge}</p>}
                    </div>
                    <form onSubmit={(e) => e.preventDefault()} role="search">
                        <label htmlFor="fandom-search">{f.search}</label>
                        <div className={styles.input}>
                            <Search size={20} />
                            <input
                                id="fandom-search"
                                type="search"
                                placeholder={f.searchHint}
                                value={input}
                                maxLength={64}
                                onChange={(e) => setInput(e.target.value)}
                            />
                        </div>
                    </form>
                </header>
                {input.trim() && (
                    <section className={styles.matches} aria-label={f.search} aria-live="polite">
                        {search.error ? (
                            <button onClick={search.retry}>
                                {c.error} · {c.retry}
                            </button>
                        ) : !search.data ? (
                            c.loading
                        ) : !search.data.length ? (
                            f.noMatches
                        ) : (
                            search.data.map((s) => (
                                <a key={s.entity + s.id} href={rankedHref(s)}>
                                    <span className={styles.type}>{c[s.entity]}</span>
                                    <strong>{label(s.name, locale)}</strong>
                                    {s.group_name && <small>{label(s.group_name, locale)}</small>}
                                    <ArrowUpRight size={15} />
                                </a>
                            ))
                        )}
                    </section>
                )}
                {!selected && !input.trim() && (
                    <div className={styles.empty}>
                        <Search size={34} />
                        <p>{f.searchHint}</p>
                        {preview && (
                            <a
                                href={fandomDetailHref(
                                    locale,
                                    PREVIEW_SHOWCASE,
                                    30,
                                    'ID',
                                    'member_rollup',
                                )}
                            >
                                {PREVIEW_SHOWCASE.name} ↗
                            </a>
                        )}
                    </div>
                )}
                {selected && (
                    <>
                        <section className={styles.controls}>
                            <div className={styles.identity}>
                                <span>{c[selected.entity]}</span>
                                <h2>{label(subject?.name, locale)}</h2>
                                {subject?.group_name && <p>{label(subject.group_name, locale)}</p>}
                            </div>
                            <div className={styles.scope}>
                                {(['fandom', 'campaign'] as const).map((scope) => (
                                    <button
                                        key={scope}
                                        aria-pressed={selected.scope === scope}
                                        onClick={() =>
                                            navigate({
                                                scope,
                                                campaign: null,
                                                ...(scope === 'campaign'
                                                    ? { country: 'ALL', days: '7' }
                                                    : {}),
                                            })
                                        }
                                    >
                                        {scope === 'fandom' ? f.fanScope : f.campaignScope}
                                    </button>
                                ))}
                            </div>
                            <p>{company ? f.campaignNote : f.fanNote}</p>
                            {data?.report_period && (
                                <p>
                                    {data.report_period.start} –{' '}
                                    {new Date(Date.parse(data.report_period.end) - 86400000)
                                        .toISOString()
                                        .slice(0, 10)}{' '}
                                    UTC
                                </p>
                            )}
                            <div className={styles.filters}>
                                <label>
                                    {c.country}
                                    <select
                                        disabled={company}
                                        value={selected.country}
                                        onChange={(e) => navigate({ country: e.target.value })}
                                    >
                                        {['ALL', 'OTHER', 'UNKNOWN', ...isoCountries].map((x) => (
                                            // The browser can name a territory differently from Node, or lack the locale (my, tl) and name all of them differently.
                                            <option key={x} value={x} suppressHydrationWarning>
                                                {market(x)}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label>
                                    {c.period}
                                    <select
                                        disabled={company}
                                        value={selected.days}
                                        onChange={(e) => navigate({ days: e.target.value })}
                                    >
                                        {[7, 30, 90].map((n) => (
                                            <option key={n} value={n}>
                                                {c.days.replace('{days}', String(n))}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                {selected.entity === 'group' && !company && (
                                    <label>
                                        {c.groupMode}
                                        <select
                                            value={selected.mode}
                                            onChange={(e) => navigate({ mode: e.target.value })}
                                        >
                                            <option value="direct">{c.direct}</option>
                                            <option value="member_rollup">{c.memberRollup}</option>
                                        </select>
                                    </label>
                                )}
                                {company && (
                                    <label>
                                        {f.choose}
                                        <select
                                            disabled={!campaigns.data?.length}
                                            value={selected.campaign || ''}
                                            onChange={(e) => navigate({ campaign: e.target.value || null })}
                                        >
                                            <option value="">{f.choose}</option>
                                            {campaigns.data?.map((a) => (
                                                <option key={a.id} value={a.id}>
                                                    {a.name}
                                                    {a.shared ? ' · ' + f.shared : ''}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                )}
                            </div>
                        </section>
                        <div role="status">
                            {report.error || campaigns.error ? (
                                <div className={styles.notice}>
                                    {report.agreement || campaigns.agreement ? (
                                        // 동의는 계정별로 서버에 저장된다. 같은 계정이 주 사이트나 앱에서 동의하면 다시 시도가 성공한다.
                                        // 자동으로 이동하지 않는다. 동의 화면이 어느 계정에 적용되는지 보여 준다.
                                        <>
                                            {f.agreementRequired}{' '}
                                            <a
                                                href={`/${locale}/required-agreement`}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                            >
                                                {f.agreementAction}
                                            </a>{' '}
                                            ·{' '}
                                            <button
                                                onClick={() => {
                                                    report.retry();
                                                    campaigns.retry();
                                                }}
                                            >
                                                {c.retry}
                                            </button>
                                        </>
                                    ) : report.error === 403 || campaigns.error === 403 ? (
                                        <>
                                            {company ? f.forbidden : c.error} ·{' '}
                                            <a href={`/${locale}/charts/business`}>{c.b2bAction}</a>
                                        </>
                                    ) : (
                                        <button
                                            onClick={() => {
                                                report.retry();
                                                campaigns.retry();
                                            }}
                                        >
                                            {c.error} · {c.retry}
                                        </button>
                                    )}
                                </div>
                            ) : company && !selected.campaign ? (
                                <p className={styles.notice}>
                                    {campaigns.data?.length ? (
                                        f.choose
                                    ) : campaigns.data ? (
                                        <>
                                            {f.forbidden} ·{' '}
                                            <a href={'/' + locale + '/charts/business'}>{c.b2bAction}</a>
                                        </>
                                    ) : (
                                        c.loading
                                    )}
                                </p>
                            ) : !data ? (
                                <p className={styles.notice}>{c.loading}</p>
                            ) : data.status !== 'ready' ? (
                                <p className={styles.notice}>
                                    {data.status === 'not_found' ? f.noMatches : c.unavailable}
                                </p>
                            ) : null}
                        </div>
                        {data?.status === 'ready' && (
                            <>
                                {!preview &&
                                    (!data.as_of ||
                                        Date.now() - Date.parse(data.as_of) >
                                            (company ? 8 : 2) * 86400000) && (
                                        <p role="status" className={styles.notice}>
                                            {c.stale}
                                        </p>
                                    )}
                                <div className={styles.meta}>
                                    <p>
                                        {data.country_basis === 'profile_at_publication'
                                            ? c.profileCountryNote
                                            : c.countryNote}
                                    </p>
                                    {data.as_of && (
                                        <time dateTime={data.as_of}>
                                            {c.published} ·{' '}
                                            {new Intl.DateTimeFormat(locale, {
                                                dateStyle: 'medium',
                                                timeStyle: 'short',
                                                timeZone: 'UTC',
                                            }).format(new Date(data.as_of))}{' '}
                                            UTC
                                        </time>
                                    )}
                                </div>
                                <div className={styles.metrics}>
                                    {groups.map((g) => (
                                        <section key={g.title}>
                                            <h3>
                                                <g.icon size={20} />
                                                {f[g.title]}
                                            </h3>
                                            {g.title === 'adAudience' && data.activity_period && (
                                                <p>
                                                    {f.assignedWeek} · {data.activity_period.start} –{' '}
                                                    {new Date(Date.parse(data.activity_period.end) - 86400000)
                                                        .toISOString()
                                                        .slice(0, 10)}{' '}
                                                    UTC
                                                </p>
                                            )}
                                            <dl>
                                                {g.keys
                                                    .filter((k) => company || (k !== 'paid_units' && k !== 'votes'))
                                                    .map((k) => (
                                                        <div key={k}>
                                                            <dt>{metric(k)}</dt>
                                                            <dd
                                                                data-available={
                                                                    data.metrics[k].status === 'available'
                                                                }
                                                            >
                                                                {cell(data.metrics[k], k)}
                                                            </dd>
                                                        </div>
                                                    ))}
                                                {company && g.title === 'paidImpact' && (
                                                    <div>
                                                        <dt>{f.net}</dt>
                                                        <dd>
                                                            {data.net_amounts
                                                                .map((m) => m.currency + ' ' + m.amount)
                                                                .join(' · ') || c.unavailable}
                                                        </dd>
                                                    </div>
                                                )}
                                            </dl>
                                        </section>
                                    ))}
                                </div>
                                <div className={styles.grid}>
                                    {/* The public report publishes rolling windows, not a history of the subject. */}
                                    {data.series_basis !== 'published_window' && (
                                        <section className={styles.card}>
                                            <h3>
                                                <Activity />
                                                {f.history}
                                            </h3>
                                            <p>
                                                {data.series_basis === 'completed_week'
                                                    ? f.completedWeek
                                                    : data.series_basis === 'utc_daily'
                                                      ? f.daily
                                                      : c.periodNote}
                                            </p>
                                            <Series points={dates} label={c.voters} empty={c.noTrend} />
                                            {dates.length > 0 && (
                                                <details>
                                                    <summary>{c.trendTable}</summary>
                                                    <table>
                                                        <thead>
                                                            <tr>
                                                                <th>{c.date}</th>
                                                                <th>{c.voters}</th>
                                                                {company && <th>{c.votes}</th>}
                                                            </tr>
                                                        </thead>
                                                        <tbody>
                                                            {dates.map((d) => (
                                                                <tr key={d.date}>
                                                                    <th>{d.date}</th>
                                                                    <td>{cell(d.voters)}</td>
                                                                    {company && <td>{cell(d.votes)}</td>}
                                                                </tr>
                                                            ))}
                                                        </tbody>
                                                    </table>
                                                </details>
                                            )}
                                        </section>
                                    )}
                                    <section className={styles.card}>
                                        <h3>{f.repeatInterval}</h3>
                                        {data.repeat_intervals.length ? (
                                            <dl className={styles.rows}>
                                                {data.repeat_intervals
                                                    .filter((x) => x.band !== 'first_observed')
                                                    .map((x) => (
                                                        <div key={x.band}>
                                                            <dt>
                                                                {x.band === 'under_1d'
                                                                    ? f.oneDay
                                                                    : x.band === '1_to_7d'
                                                                      ? f.oneWeek
                                                                      : f.later}
                                                            </dt>
                                                            <dd>{cell(x.count)}</dd>
                                                        </div>
                                                    ))}
                                            </dl>
                                        ) : (
                                            <p>{c.unavailable}</p>
                                        )}
                                    </section>
                                    <section className={styles.card}>
                                        <h3>{f.marketValue}</h3>
                                        {data.markets.length ? (
                                            <div className={styles.scroll}>
                                                <table>
                                                    <thead>
                                                        <tr>
                                                            <th>{c.country}</th>
                                                            <th>{c.voters}</th>
                                                            <th>{f.buyers}</th>
                                                            {company && <th>{f.paid_units}</th>}
                                                            {company && <th>{f.net}</th>}
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {data.markets.map((m) => (
                                                            <tr key={m.country}>
                                                                <th>{market(m.country)}</th>
                                                                <td>{cell(m.voters)}</td>
                                                                <td>{cell(m.buyers)}</td>
                                                                {company && <td>{cell(m.paid_units)}</td>}
                                                                {company && (
                                                                    <td>
                                                                        {m.net_amounts
                                                                            .map(
                                                                                (x) =>
                                                                                    x.currency +
                                                                                    ' ' +
                                                                                    x.amount,
                                                                            )
                                                                            .join(' · ') || c.unavailable}
                                                                    </td>
                                                                )}
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        ) : (
                                            <p>{c.unavailable}</p>
                                        )}
                                    </section>
                                </div>
                                <p className={styles.note}>
                                    {f.coverage} {company ? f.campaignNote : c.purchaserNote}
                                </p>
                            </>
                        )}
                    </>
                )}
                <footer>
                    <a href={'/' + locale + '/charts/business'}>{c.b2bAction} ↗</a>
                </footer>
            </div>
        </div>
    );
}

function Series({ points, label, empty }: { points: FandomReport['series']; label: string; empty: string }) {
    const max = Math.max(1, ...points.map((p) => p.voters.value ?? 0));
    if (!points.some((p) => p.voters.value !== null)) return <p>{empty}</p>;
    const x = (i: number) => 12 + (points.length > 1 ? i / (points.length - 1) : 0.5) * 456;
    const y = (v: number) => 123 - (v / max) * 100;
    return (
        <svg viewBox="0 0 480 144" className={styles.series} role="img" aria-label={label}>
            {[23, 73, 123].map((n) => (
                <line key={n} x1="10" x2="470" y1={n} y2={n} stroke="#e2ddec" strokeDasharray="3 4" />
            ))}
            {points.map((p, i) => {
                const v = p.voters.value,
                    last = points[i - 1];
                if (v === null) return null;
                return (
                    <g key={p.date}>
                        {last?.voters.value != null &&
                            Date.parse(p.date) - Date.parse(last.date) === 86400000 && (
                                <line
                                    x1={x(i - 1)}
                                    y1={y(last.voters.value)}
                                    x2={x(i)}
                                    y2={y(v)}
                                    stroke="#7458cc"
                                    strokeWidth="3"
                                />
                            )}
                        <circle cx={x(i)} cy={y(v)} r="3" fill="#58439e">
                            <title>
                                {p.date} · {v}
                            </title>
                        </circle>
                    </g>
                );
            })}
        </svg>
    );
}
