// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  createSessionCookieStore,
  parseCookiePairs,
  resolveSessionCookies,
  sharedCookieDomain,
} from '@/lib/supabase/session-cookies';
import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies';
import { cookiePairs, encoded, nowSeconds, session, STORAGE_KEY, SUPABASE_URL, VERIFIER_KEY, type FixtureSession } from '../../helpers/auth-session-fixture';

const header = (...sets: (FixtureSession | [string, string])[]) =>
  sets.flatMap((entry) => (Array.isArray(entry) ? [entry] : cookiePairs(entry))).map(([name, value]) => `${name}=${value}`).join('; ');
const resolve = (text: string) => resolveSessionCookies(parseCookiePairs(text));
const picked = (text: string) => {
  const values = resolve(text).values;
  let joined = values.get(STORAGE_KEY) ?? '';
  for (let i = 0; values.has(`${STORAGE_KEY}.${i}`); i += 1) joined += values.get(`${STORAGE_KEY}.${i}`);
  return joined ? JSON.parse(Buffer.from(joined.replace(/^base64-/, ''), 'base64url').toString('utf8')).refresh_token : null;
};

/** 사용자 정보가 access token 과 같은가 */
const readable = (value: FixtureSession) =>
  JSON.stringify(JSON.parse(Buffer.from(value.access_token.split('.')[1], 'base64url').toString('utf8')).user_metadata) === JSON.stringify(value.user.user_metadata);

const response = () => {
  const headers = new Headers();
  const named = new Map<string, { value?: string; maxAge?: number }>();
  return {
    headers,
    named,
    cookies: { set: (cookie: { name: string }) => named.set(cookie.name, cookie) },
  };
};

const now = nowSeconds();
const older = session('older', now + 100);
const newer = session('newer', now + 3000);
const longOlder = session('long-older', now + 100, { padding: 4000 });
const longNewer = session('long-newer', now + 3000, { padding: 4000 });

describe('resolveSessionCookies', () => {
  it.each([
    ['newer last', header(older, newer), 'newer'],
    ['newer first', header(newer, older), 'newer'],
    ['chunked, newer last', header(longOlder, longNewer), 'long-newer'],
    ['chunked, newer first', header(longNewer, longOlder), 'long-newer'],
    ['an unchunked copy and a newer chunked copy', header(older, longNewer), 'long-newer'],
    ['a chunked copy and a newer unchunked copy', header(longOlder, newer), 'newer'],
    ['copies of different lengths', header(session('three', now + 3000, { padding: 7000 }), longOlder), 'three'],
    ['a shorter newer copy over a longer one', header(session('three', now + 100, { padding: 7000 }), longNewer), 'long-newer'],
  ])('picks the newest session whatever the order: %s', (_label, text, expected) => {
    expect(picked(text)).toBe(expected);
    expect(resolve(text).stale).toBe(true);
  });

  it('keeps chunks of one session together when the copies are interleaved', () => {
    const [a0, a1] = cookiePairs(longOlder);
    const [b0, b1] = cookiePairs(longNewer);
    for (const text of [header(a0, b0, b1, a1), header(b0, a0, a1, b1), header(a0, a1, b1, b0)]) expect(picked(text)).toBe('long-newer');
  });

  it('finds the newest session when its chunks stand at different places and no whole copy is readable', () => {
    const plain = cookiePairs(session('plain-old', now + 100, { padding: 4000 }));
    // 배열로 싸면 두 사본의 조각을 이어도 JSON 이 성립하지 않는다
    const wrapped = session('plain-new', now + 3000);
    const longer = cookiePairs({ ...wrapped, user: { ...wrapped.user, padding: ['x'.repeat(4000)] } });
    const values = resolve(header(longer[0], plain[0], plain[1], longer[1])).values;
    expect(longer.every(([name, value]) => values.get(name) === value)).toBe(true);
  });

  it('looks at the last copies, and at a bounded number of them', () => {
    const planted = Array.from({ length: 30 }, (_, i) => cookiePairs(session(`planted-${i}`, now + 9000 + i, { padding: 4000 }))).flat();
    expect(picked(header(...planted, ...cookiePairs(longOlder), ...cookiePairs(longNewer), ...cookiePairs(longOlder), ...cookiePairs(longOlder)))).toBe('long-newer');
  });

  it('finds the newest whole copy among seven duplicated chunks, wherever it stands', () => {
    const oldPairs = cookiePairs(session('seven-old', now + 100, { padding: 15000 }));
    const newPairs = cookiePairs(session('seven-new', now + 3000, { padding: 15000 }));
    expect(newPairs.length).toBeGreaterThanOrEqual(7);
    for (const order of [[newPairs, oldPairs], [oldPairs, newPairs]]) {
      const values = resolve(header(...order.flat())).values;
      expect(newPairs.every(([name, value]) => values.get(name) === value)).toBe(true);
    }
  });

  it.each([
    ['old long first', 7000, 4000, true], ['old long last', 7000, 4000, false],
    ['old short first', 4000, 7000, true], ['old short last', 4000, 7000, false],
    ['same length, old first', 4000, 4000, true], ['same length, old last', 4000, 4000, false],
  ])('never joins the new token with the user of the old copy: %s', (_label, oldPadding, newPadding, oldFirst) => {
    const was = { ...session('was', now + 100, { padding: oldPadding }) };
    const is = { ...session('is', now + 3000, { padding: newPadding }) };
    was.user = { ...was.user, padding: 'a'.repeat(oldPadding), name: 'old' };
    is.user = { ...is.user, padding: 'b'.repeat(newPadding), name: 'new' };
    const values = resolve(oldFirst ? header(was, is) : header(is, was)).values;
    let text = '';
    for (let i = 0; values.has(`${STORAGE_KEY}.${i}`); i += 1) text += values.get(`${STORAGE_KEY}.${i}`);
    expect(JSON.parse(Buffer.from(text.slice(7), 'base64url').toString('utf8'))).toEqual(is);
  });

  it('ignores a leftover chunk of a longer session', () => {
    const leftover = cookiePairs(session('gone', now + 50, { padding: 7000 }))[2];
    const text = header(...cookiePairs(longNewer), leftover);
    expect(picked(text)).toBe('long-newer');
    expect(resolve(text).stale).toBe(true);
    expect([...resolve(text).values.keys()]).toEqual([`${STORAGE_KEY}.0`, `${STORAGE_KEY}.1`]);
  });

  it('prefers a readable copy to a damaged one', () => {
    expect(picked(header([STORAGE_KEY, 'base64-%%%'], older))).toBe('older');
    expect(picked(header(older, [STORAGE_KEY, 'base64-bm90IGpzb24']))).toBe('older');
  });

  it('splits the header like Next, so that both see the same cookies', () => {
    const text = `a=1; b="q"; ${STORAGE_KEY}="${encoded(newer)}"; bad=%E0%A4%A; c = 2;d=3; e=a=b; f=`;
    const next = new RequestCookies(new Headers({ cookie: text })).getAll().map(({ name, value }) => [name, value]);
    expect(parseCookiePairs(text).map(({ name, value }) => [name, value])).toEqual(next);
  });

  it('uses none of several unreadable copies, and leaves a single one alone', () => {
    const quoted = resolve(header([STORAGE_KEY, `"${encoded(newer)}"`], [STORAGE_KEY, `"${encoded(older)}"`]));
    expect([quoted.values.size, quoted.stale]).toEqual([0, true]);
    expect(resolve(header([STORAGE_KEY, `"${encoded(newer)}"`])).values.size).toBe(1);
  });

  it('takes a newer first chunk whose unchanged rest exists only in the older copy', () => {
    const [oldHead, tail] = cookiePairs(session('gen-1', now + 100, { padding: 4000 }));
    const [newHead, sameTail] = cookiePairs(session('gen-2', now + 3000, { padding: 4000 }));
    expect(sameTail).toEqual(tail);
    for (const order of [[oldHead, tail, newHead], [newHead, oldHead, tail]]) {
      expect(picked(header(...order))).toBe('gen-2');
    }
  });

  it('never joins chunks when the credentials themselves are spread over several', () => {
    const long = { padding: 4000, claims: 4000 };
    const a = cookiePairs(session('a', now + 100, long));
    const b = cookiePairs(session('b', now + 3000, long));
    for (const order of [[...a, ...b], [...b, ...a], [a[0], b[0], b[1], a[1], a[2], b[2], ...a.slice(3), ...b.slice(3)]]) {
      const result = resolve(header(...order));
      expect([result.values.size, result.stale]).toEqual([0, true]);
    }
    expect(picked(header(...b))).toBe('b');
    expect(picked(header(...b, [`${STORAGE_KEY}.${b.length}`, 'leftover']))).toBe('b');
  });

  it('the credentials may end exactly at the end of the first chunk, not after it', () => {
    let safe = 0;
    for (let claims = 1300; claims < 1800; claims += 1) {
      const a = session('refresh-a', now + 100, { padding: 4000, claims });
      const b = session('refresh-b', now + 3000, { padding: 4000, claims });
      const [x, y] = [cookiePairs(a), cookiePairs(b)];
      const crossed = header(x[0], y[0], ...y.slice(1).flatMap((pair, i) => [pair, x[i + 1]]));
      const token = picked(crossed);
      expect([null, 'refresh-b']).toContain(token);
      if (token) safe += 1;
    }
    expect(safe).toBeGreaterThan(0);
    expect(safe).toBeLessThan(500);
  });

  it('does not trust a first chunk that leaves the time to another chunk', () => {
    const late = (value: FixtureSession) => { const { expires_at, ...rest } = value; return cookiePairs({ ...rest, expires_at } as FixtureSession); };
    const a = late(session('late-a', now + 100, { padding: 4000 }));
    const b = late(session('late-b', now + 3000, { padding: 4000 }));
    expect(resolve(header(a[0], b[0], b[1], a[1])).values.size).toBe(0);
    expect(picked(header(...b))).toBe('late-b');
  });

  it.each([['in order', false], ['crossed', true]])('keeps the account of the token together with it, chunks %s', (_label, crossed) => {
    const a = cookiePairs(session('account-a', now + 100, { padding: 4000, name: 'Account A', userId: '00000000-0000-0000-0000-00000000000a' }));
    const b = cookiePairs(session('account-b', now + 3000, { padding: 4000, name: 'Account B', userId: '00000000-0000-0000-0000-00000000000b' }));
    const values = resolve(header(...(crossed ? [a[0], b[0], b[1], a[1]] : [a[0], a[1], b[0], b[1]]))).values;
    expect(b.every(([name, value]) => values.get(name) === value)).toBe(true);
  });

  it('keeps a session whose user was edited after the token was issued', () => {
    const edited = session('edited', now + 3000, { padding: 4000 });
    edited.user = { ...edited.user, user_metadata: { name: 'changed later' } };
    expect(readable(edited)).toBe(false);
    expect(picked(header(edited))).toBe('edited');
    expect(picked(header(longOlder, edited))).toBe('edited');
    expect(picked(header(older, edited))).toBe('edited');
  });

  it('does not fall back to an older copy when the newer one cannot be told apart', () => {
    const fits = cookiePairs(session('fits', now + 100, { padding: 4000 }));
    for (const claims of [1500, 1700, 2500, 4000]) {
      const long = cookiePairs(session('long', now + 3000, { padding: 4000, claims }));
      for (const order of [[...fits, ...long], [...long, ...fits], [fits[0], long[0], ...long.slice(1), ...fits.slice(1)]]) {
        expect(['long', null]).toContain(picked(header(...order)));
      }
      expect(['long', null]).toContain(picked(header(...long, [STORAGE_KEY, encoded(older)])));
    }
  });

  describe('a first chunk whose rest is missing or belongs to another session', () => {
    const other = { userId: '00000000-0000-0000-0000-0000000000bb', name: 'other' };
    // GoTrue 의 사용자 정보는 로그인 수단(identities)으로 끝난다
    const withIdentity = (value: FixtureSession): FixtureSession => ({ ...value, user: { ...value.user, identities: [{ provider: 'google', user_id: value.user.id }] } });
    const mine = withIdentity(session('mine', now + 3000, { padding: 4000, name: 'me' }));
    const [head, tail] = cookiePairs(mine);
    const theirs = cookiePairs(withIdentity(session('theirs', now + 100, { padding: 4000, ...other })));
    const read = (text: string) => JSON.parse(Buffer.from(resolve(text).values.get(STORAGE_KEY)!.slice(7), 'base64url').toString('utf8'));

    it.each([
      ['no rest', header(head)],
      ['a rest that does not continue it', header(head, [`${STORAGE_KEY}.1`, 'fX0'])],
      ['a damaged rest', header(head, [`${STORAGE_KEY}.1`, '%%%'])],
      ['the rest of another account', header(head, theirs[1])],
      ['the rest of another account, twice', header(head, theirs[1], theirs[1])],
      ['an older whole copy', header(head, [`${STORAGE_KEY}.1`, 'fX0'], [STORAGE_KEY, encoded(older)])],
      ['an older first chunk', header(theirs[0], head, [`${STORAGE_KEY}.1`, 'fX0'])],
      ['an older first chunk behind it', header(head, theirs[0], [`${STORAGE_KEY}.1`, 'fX0'])],
    ])('is read with the user of its own token: %s', (_label, text) => {
      const result = resolve(text);
      expect([...result.values.keys()]).toEqual([STORAGE_KEY]);
      expect(result.stale).toBe(true);
      expect(read(text)).toMatchObject({ access_token: mine.access_token, refresh_token: 'mine', expires_at: mine.expires_at, token_type: 'bearer', user: { id: mine.user.id, aud: 'authenticated', role: 'authenticated', user_metadata: { name: 'me' }, app_metadata: {} } });
    });

    it('is forwarded as one cookie, and replaced by the next write', () => {
      const text = `a=1; ${header(head, [`${STORAGE_KEY}.1`, 'fX0'])}; z=2`;
      const store = createSessionCookieStore(text, 'www.picnic.fan', { background: true });
      const forwarded = store.requestHeader()!;
      expect(forwarded.split('; ').map((pair) => pair.split('=')[0])).toEqual(['a', 'z', STORAGE_KEY]);
      expect(resolve(forwarded).values.get(STORAGE_KEY)).toBe(resolve(text).values.get(STORAGE_KEY));
      expect(resolve(forwarded).stale).toBe(false);
      expect(store.cookies.getAll().map(({ name }) => name)).toEqual(['a', 'z', STORAGE_KEY]);
      store.cookies.setAll([{ name: STORAGE_KEY, value: '', options: { path: '/', maxAge: 0 } }, ...cookiePairs(longNewer).map(([name, value]) => ({ name, value, options: { path: '/' } }))]);
      const res = response();
      store.applyTo(res);
      expect(cookiePairs(longNewer).every(([name, value]) => res.named.get(name)?.value === value)).toBe(true);
      expect(res.named.get(STORAGE_KEY)).toMatchObject({ value: '', maxAge: 0 });
    });

    it('is removed whole by a logout', () => {
      const store = createSessionCookieStore(header(head, [`${STORAGE_KEY}.1`, 'fX0']), 'www.picnic.fan');
      store.clearSession(SUPABASE_URL);
      const res = response();
      store.applyTo(res);
      for (const name of [`${STORAGE_KEY}.0`, `${STORAGE_KEY}.1`]) expect(res.named.get(name)).toMatchObject({ value: '', maxAge: 0 });
    });

    it('the rest of the same account is used when it continues the first chunk', () => {
      expect(picked(header(head, tail))).toBe('mine');
      expect([...resolve(header(head, tail)).values.keys()]).toEqual([`${STORAGE_KEY}.0`, `${STORAGE_KEY}.1`]);
      expect(resolve(header(head, tail)).stale).toBe(false);
    });

    it('needs all three credentials and a readable token', () => {
      const text = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url').slice(0, 2400);
      const part = (value: Record<string, unknown>) => header([`${STORAGE_KEY}.0`, `base64-${text({ ...value, user: { padding: 'x'.repeat(4000) } })}`]);
      const { access_token, expires_at, refresh_token } = mine;
      expect(picked(part({ access_token, expires_at, refresh_token }))).toBe('mine');
      for (const broken of [{ access_token, expires_at }, { access_token, refresh_token }, { expires_at, refresh_token }, { refresh_token, access_token, expires_at }, { access_token: 'not.a.token', expires_at, refresh_token },
        { access_token: ['h', Buffer.from('{"exp":1}').toString('base64url'), 's'].join('.'), expires_at, refresh_token }]) {
        const values = resolve(part(broken)).values;
        expect([...values.keys()]).toEqual([`${STORAGE_KEY}.0`]); // 겹치지 않은 것은 손대지 않는다
      }
    });

    it('takes no credentials from a text that the user wrote', () => {
      const name = '","refresh_token":"planted","expires_at":9999999999,"access_token":"planted';
      const [first] = cookiePairs(session('real', now + 3000, { padding: 4000, name }));
      expect(read(header(first))).toMatchObject({ refresh_token: 'real', expires_at: now + 3000, user: { user_metadata: { name } } });
    });

    it('every mixture of two sessions is read as the session of its first chunk', () => {
      for (const [p, q] of [[4000, 4000], [4000, 7000], [7000, 4000], [2300, 4000], [4000, 2300]]) for (const account of [{}, other]) {
        const a = cookiePairs(session('a', now + 100, { padding: p }));
        const b = cookiePairs(session('b', now + 3000, { padding: q, ...account }));
        for (let mask = 0; mask < 2 ** Math.max(a.length, b.length); mask += 1) {
          const mixed = Array.from({ length: Math.max(a.length, b.length) }, (_, i) => ((mask >> i) & 1 ? b[i] : a[i])).filter(Boolean) as [string, string][];
          if (mixed[0]?.[0] !== `${STORAGE_KEY}.0`) continue;
          expect(picked(header(...mixed))).toBe(mask & 1 ? 'b' : 'a');
        }
      }
    });
  });

  it('is not disturbed by garbage in another scope', () => {
    for (const garbage of ['garbage', 'base64-AAAA', `base64-${Buffer.from('{"x":1').toString('base64url')}`]) {
      expect(picked(header([`${STORAGE_KEY}.0`, garbage], ...cookiePairs(longNewer)))).toBe('long-newer');
      expect(picked(header(...cookiePairs(longNewer), [`${STORAGE_KEY}.0`, garbage]))).toBe('long-newer');
    }
  });

  it('takes the later of two copies of one second, and the newer of three', () => {
    expect(picked(header(session('one', now + 100), session('two', now + 100)))).toBe('two');
    expect(picked(header(session('one', now + 100), session('three', now + 200), session('two', now + 100)))).toBe('three');
  });

  it('reads percent-encoded values', () => {
    const plain = (value: FixtureSession) => encodeURIComponent(JSON.stringify(value));
    expect(resolve(header([STORAGE_KEY, plain(newer)], [STORAGE_KEY, plain(older)])).values.get(STORAGE_KEY)).toBe(JSON.stringify(newer));
  });

  it('resolves each project on its own', () => {
    const text = header(older, newer) + `; sb-other-auth-token=${encoded(older)}`;
    const result = resolve(text);
    expect(result.values.get(STORAGE_KEY)).toBe(encoded(newer));
    expect(result.values.get('sb-other-auth-token')).toBe(encoded(older));
  });

  it('leaves an ordinary single copy and a damaged only copy alone', () => {
    expect(resolve(header(newer)).stale).toBe(false);
    expect(resolve(header(longNewer)).stale).toBe(false);
    const damaged = resolve(header([STORAGE_KEY, 'damaged']));
    expect(damaged.stale).toBe(false);
    expect(damaged.values.get(STORAGE_KEY)).toBe('damaged');
  });

  it('does not treat the verifier or other cookies as a session', () => {
    const result = resolve(`${VERIFIER_KEY}=a; ${VERIFIER_KEY}=b; locale=ko; locale=en`);
    expect(result.values.size).toBe(0);
    expect(result.stale).toBe(false);
  });

  it('stays bounded when someone sends many copies', () => {
    const many = Array.from({ length: 40 }, (_, i) => [[`${STORAGE_KEY}.0`, `a${i}`], [`${STORAGE_KEY}.1`, `b${i}`], [`${STORAGE_KEY}.2`, `c${i}`]] as [string, string][]).flat();
    const started = performance.now();
    resolve(header(...many));
    const deep = Array.from({ length: 12 }, (_, i) => Array.from({ length: 4 }, (_x, c) => [`${STORAGE_KEY}.${i}`, `${c}`] as [string, string])).flat();
    resolve(header(...deep));
    const head = cookiePairs(longNewer)[0];
    resolve(header(...Array.from({ length: 4 }, () => head), ...Array.from({ length: 11 }, (_, i) => Array.from({ length: 4 }, (_x, c) => [`${STORAGE_KEY}.${i + 1}`, `${c}`] as [string, string])).flat()));
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('sharedCookieDomain', () => {
  it.each([
    ['www.picnic.fan', '.picnic.fan'], ['picnic.fan', '.picnic.fan'], ['WWW.Picnic.Fan:443', '.picnic.fan'], ['preview.picnic.fan', '.picnic.fan'],
    ['localhost:3000', null], ['127.0.0.1', null], ['picnic-web-git-x.vercel.app', null], ['picnic.fan.evil.example', null],
    ['evilpicnic.fan', null], ['', null], [null, null], [undefined, null],
    ['evil.example/.picnic.fan', null], ['evil.example?.picnic.fan', null], ['a@www.picnic.fan', null], ['www.picnic.fan.', null],
  ])('%s → %s', (host, expected) => {
    expect(sharedCookieDomain(host)).toBe(expected);
  });
});

describe('createSessionCookieStore', () => {
  const options = { path: '/', sameSite: 'lax' as const, maxAge: 100, domain: '.picnic.fan' };

  it('writes nothing when the client wrote nothing, even if the copies are duplicated', () => {
    const store = createSessionCookieStore(header(older, newer), 'www.picnic.fan');
    const res = response();
    store.applyTo(res);
    expect(res.named.size).toBe(0);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('writes every chunk host-only and expires every shared copy, also chunks the client left unchanged', () => {
    const [first, second] = cookiePairs(longNewer);
    const store = createSessionCookieStore(header(longNewer, [`${STORAGE_KEY}.2`, 'leftover']), 'www.picnic.fan');
    store.cookies.setAll([{ name: first[0], value: 'changed', options }]);
    const res = response();
    store.applyTo(res);
    expect(res.named.get(first[0])).toMatchObject({ value: 'changed' });
    expect(res.named.get(second[0])).toMatchObject({ value: second[1], path: '/', sameSite: 'lax' });
    expect(res.named.get(`${STORAGE_KEY}.2`)).toMatchObject({ value: '', maxAge: 0 });
    for (const cookie of res.named.values()) expect(cookie).not.toHaveProperty('domain');
    expect(res.headers.getSetCookie().map((line) => line.split('=')[0]).sort()).toEqual([0, 1, 2].map((i) => `${STORAGE_KEY}.${i}`));
    for (const line of res.headers.getSetCookie()) {
      expect(line).toMatch(/Domain=\.picnic\.fan/);
      expect(line).toMatch(/Max-Age=0/);
      expect(line).toMatch(/Path=\//);
    }
  });

  it('removes both copies when the client removes the session', () => {
    const store = createSessionCookieStore(header(older, newer), 'www.picnic.fan');
    store.cookies.setAll([{ name: STORAGE_KEY, value: '', options: { ...options, maxAge: 0 } }]);
    const res = response();
    store.applyTo(res);
    expect(res.named.get(STORAGE_KEY)).toMatchObject({ value: '', maxAge: 0 });
    expect(res.headers.getSetCookie()).toHaveLength(1);
  });

  it('does not touch the session cookie of another project', () => {
    const store = createSessionCookieStore(`${header(newer)}; sb-other-auth-token=${encoded(older)}`, 'www.picnic.fan');
    store.cookies.setAll([{ name: STORAGE_KEY, value: 'changed', options }]);
    const res = response();
    store.applyTo(res);
    expect([...res.named.keys()]).toEqual([STORAGE_KEY]);
    expect(res.headers.getSetCookie().join()).not.toContain('sb-other');
  });

  it.each(['localhost:3000', 'picnic-web-git-x.vercel.app'])('on %s a verifier is removed host-only', (host) => {
    const store = createSessionCookieStore(`${VERIFIER_KEY}=${encoded('v')}`, host);
    store.cookies.setAll([{ name: VERIFIER_KEY, value: '', options: { path: '/', maxAge: 0 } }]);
    const res = response();
    store.applyTo(res);
    expect(res.named.get(VERIFIER_KEY)).toMatchObject({ value: '', maxAge: 0 });
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('clears only the session of its own project', () => {
    const store = createSessionCookieStore(`${header(longNewer)}; sb-other-auth-token=${encoded(older)}`, 'www.picnic.fan');
    store.cookies.setAll([{ name: STORAGE_KEY, value: 'just-written', options }]);
    store.clearSession(SUPABASE_URL);
    const res = response();
    store.applyTo(res);
    expect([...res.named.keys()].sort()).toEqual([STORAGE_KEY, `${STORAGE_KEY}.0`, `${STORAGE_KEY}.1`]);
    for (const cookie of res.named.values()) expect(cookie).toMatchObject({ value: '', maxAge: 0 });
    expect(res.headers.getSetCookie().join()).not.toContain('sb-other');
  });

  it('shows the client its own writes', () => {
    const store = createSessionCookieStore(header(newer), 'www.picnic.fan');
    store.cookies.setAll([{ name: `${STORAGE_KEY}.0`, value: 'a', options }, { name: STORAGE_KEY, value: '', options }]);
    expect(store.cookies.getAll()).toEqual([{ name: `${STORAGE_KEY}.0`, value: 'a' }]);
  });

  it('marks the cookies Secure on https, not on localhost', () => {
    for (const [host, secure] of [['www.picnic.fan', true], ['localhost:3000', undefined]] as const) {
      const store = createSessionCookieStore(header(longNewer), host, { secure: true });
      store.cookies.setAll([{ name: `${STORAGE_KEY}.0`, value: 'changed', options }]);
      const res = response();
      store.applyTo(res);
      expect(res.named.size).toBe(2);
      for (const cookie of res.named.values()) expect((cookie as { secure?: boolean }).secure).toBe(secure);
    }
  });

  it('in the background it renews a session but never only removes one', () => {
    const removal = createSessionCookieStore(header(longNewer), 'www.picnic.fan', { background: true });
    removal.cookies.setAll([0, 1].map((i) => ({ name: `${STORAGE_KEY}.${i}`, value: '', options })));
    const nothing = response();
    removal.applyTo(nothing);
    expect(nothing.named.size).toBe(0);
    expect(nothing.headers.getSetCookie()).toEqual([]);

    const renewal = createSessionCookieStore(header(longNewer), 'www.picnic.fan', { background: true });
    renewal.cookies.setAll([{ name: STORAGE_KEY, value: 'short', options }, ...[0, 1].map((i) => ({ name: `${STORAGE_KEY}.${i}`, value: '', options }))]);
    const renewed = response();
    renewal.applyTo(renewed);
    expect(renewed.named.get(STORAGE_KEY)).toMatchObject({ value: 'short' });
    expect(renewed.named.get(`${STORAGE_KEY}.1`)).toMatchObject({ value: '', maxAge: 0 });

    removal.clearSession(SUPABASE_URL);
    const cleared = response();
    removal.applyTo(cleared);
    expect(cleared.named.size).toBe(2);
  });

  it('never touches the verifier in the background', () => {
    const text = `${header(newer)}; ${VERIFIER_KEY}=${encoded('v')}`;
    const keep = createSessionCookieStore(text, 'www.picnic.fan', { background: true });
    keep.cookies.setAll([{ name: VERIFIER_KEY, value: '', options }, { name: `${STORAGE_KEY}-flow-abcdefgh-code-verifier`, value: '', options }, { name: STORAGE_KEY, value: 'renewed', options }]);
    const res = response();
    keep.applyTo(res);
    expect([...res.named.keys()]).toEqual([STORAGE_KEY]);
    expect(res.headers.getSetCookie().join()).not.toContain('verifier');
  });

  it('removes the verifier at both scopes after an exchange', () => {
    const store = createSessionCookieStore(`${VERIFIER_KEY}=${encoded('v')}`, 'www.picnic.fan');
    store.cookies.setAll([{ name: VERIFIER_KEY, value: '', options: { ...options, maxAge: 0 } }]);
    const res = response();
    store.applyTo(res);
    expect(res.named.get(VERIFIER_KEY)).toMatchObject({ value: '', maxAge: 0 });
    expect(res.headers.getSetCookie()).toEqual([expect.stringMatching(new RegExp(`^${VERIFIER_KEY}=;.*Domain=\\.picnic\\.fan`))]);
  });

  it.each(['localhost:3000', 'picnic-web-git-x.vercel.app', null])('on %s it writes host-only, removes obsolete chunks and expires nothing shared', (host) => {
    const store = createSessionCookieStore(header(longNewer), host, { hideSession: true });
    store.cookies.setAll([{ name: STORAGE_KEY, value: 'new-login', options: { path: '/', sameSite: 'lax' } }]);
    const res = response();
    store.applyTo(res);
    expect(res.named.get(STORAGE_KEY)).toMatchObject({ value: 'new-login' });
    for (const i of [0, 1]) expect(res.named.get(`${STORAGE_KEY}.${i}`)).toMatchObject({ value: '', maxAge: 0 });
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('forwards one copy and keeps every other cookie byte for byte', () => {
    const text = `locale=ko; ${header(longOlder, longNewer)}; odd="a b"; ${VERIFIER_KEY}=v; empty=`;
    const forwarded = createSessionCookieStore(text, 'www.picnic.fan').requestHeader();
    expect(forwarded).toBe(`locale=ko; ${header(longNewer)}; odd="a b"; ${VERIFIER_KEY}=v; empty=`);
    expect(createSessionCookieStore(`locale=ko; ${header(newer)}`, 'www.picnic.fan').requestHeader()).toBeNull();
    expect(createSessionCookieStore(null, 'www.picnic.fan').requestHeader()).toBeNull();
  });
});
