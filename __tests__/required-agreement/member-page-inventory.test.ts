// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agreementPathKind } from '@/lib/required-agreement/contract';

/**
 * PICNIC-3353 회원 화면 목록.
 *
 * 미들웨어는 동의 상태 조회가 실패하면 회원 화면(`/mypage/**`, `/ads/**`)만 막고 공개 화면은 통과시킨다(D3).
 * 그 전제는 "서버에서 세션을 읽어 응답에 싣는 화면은 회원 화면이다"이다. 세션을 읽는 page·layout 이
 * 공개 경로에 생기면 여기서 실패한다. 세션을 읽는다: `@/lib/supabase/server` 의 세션 함수나
 * `next/headers` 의 cookies 를 임포트하는 모듈, 또는 그런 모듈을 (클라이언트 모듈을 거치지 않고) 임포트하는 모듈.
 */
const ROOT = path.resolve(__dirname, '../..');

const SESSION_SERVER_MODULE = 'lib/supabase/server';
// 쿠키 세션을 읽는 함수. createPublicSupabaseServerClient·createPublicSupabaseClient 는 세션 없이 읽는다.
const SESSION_FUNCTIONS = new Set([
  'getServerUser',
  'createSupabaseServerClient',
  'createServerSupabaseClient',
  'createServerSupabaseClientWithCookies',
  'withAuth',
  'withAuthAndWithdrawalCheck',
  'isWithdrawnUser',
]);

/**
 * 공개 경로이지만 세션을 읽는 화면. 이유가 없으면 넣지 않는다.
 * 키는 저장소 기준 파일 경로다.
 */
const PUBLIC_SESSION_EXCEPTIONS: Readonly<Record<string, string>> = {
  'app/[lang]/(main)/vote/page.tsx':
    '?status=admin 일 때만 getCurrentUserContext 로 관리자 여부를 읽어 목록 필터를 정한다. 회원 정보를 응답에 싣지 않는다.',
  'app/[lang]/(mypage)/faq/page.tsx':
    'policy-service 모듈이 약관용으로 쿠키 클라이언트를 임포트한다. FAQ 는 공개 행만 읽고 회원 정보를 싣지 않는다.',
  'app/[lang]/(main)/vote/[id]/page.tsx':
    'VoteDetailFetcher 가 아직 공개되지 않은 투표에서만 getCurrentUserContext 로 관리자 여부를 읽는다(아니면 404). 회원 정보를 싣지 않는다.',
  'app/[lang]/(main)/star-candy/page.tsx':
    'StarCandyProductsFetcher 가 reviewerSession 으로 결제 심사 계정인지만 읽어 심사 창을 연다. 심사 창의 서버 액션은 회원 API 판정(T2)을 거친다.',
  'app/[lang]/(main)/rewards/[id]/page.tsx':
    'reward-service 는 fetchers 에서 CacheOptions 타입만 가져오고(type 키워드 없음), 리워드는 쿠키 없는 클라이언트로 읽는다.',
  'app/[lang]/download/page.tsx':
    'supabase-service 배럴에서 getLatestVersion 만 쓴다. version.ts 는 쿠키 없는 공개 클라이언트로 읽는다.',
};

function walk(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs).flatMap((name) => {
    const rel = path.posix.join(dir, name);
    if (name === 'node_modules' || name.startsWith('.')) return [];
    return statSync(path.join(ROOT, rel)).isDirectory() ? walk(rel) : [rel];
  });
}

const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

// 주석을 지운다. 주석 안의 임포트 예시를 세지 않는다.
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

function isClientModule(source: string): boolean {
  return /^\s*['"]use client['"]/.test(stripComments(source).trimStart());
}

interface ImportRecord {
  specifier: string;
  names: string[] | '*';
}

function importsOf(source: string): ImportRecord[] {
  const text = stripComments(source);
  const records: ImportRecord[] = [];
  const statement = /(?:import|export)\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  for (const match of Array.from(text.matchAll(statement))) {
    if (match[1]) continue; // 타입만 임포트하면 실행되지 않는다
    const clause = match[2];
    const named = /\{([\s\S]*)\}/.exec(clause);
    const names = named
      ? named[1].split(',').map((part) => part.trim()).filter((part) => part && !part.startsWith('type ')).map((part) => part.split(/\s+as\s+/)[0].trim())
      : [];
    records.push({ specifier: match[3], names: /\*/.test(clause) ? '*' : names });
  }
  for (const match of Array.from(text.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/g))) records.push({ specifier: match[1], names: '*' });
  return records;
}

const EXTENSIONS = ['.ts', '.tsx', '/index.ts', '/index.tsx'];

/** 저장소 안의 모듈 경로(확장자 포함). 패키지면 null. */
function resolve(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith('@/')) base = specifier.slice(2);
  else if (specifier.startsWith('.')) base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
  else return null;
  if (/\.(ts|tsx)$/.test(base) && existsSync(path.join(ROOT, base))) return base;
  for (const extension of EXTENSIONS) {
    if (existsSync(path.join(ROOT, base + extension))) return base + extension;
  }
  return null;
}

const isSessionModule = (rel: string) => rel === `${SESSION_SERVER_MODULE}.ts`;

const memo = new Map<string, string[] | null>();

/** 세션을 읽는 경로(임포트 사슬). 읽지 않으면 null. */
function sessionChain(rel: string, visiting = new Set<string>()): string[] | null {
  if (memo.has(rel)) return memo.get(rel)!;
  if (visiting.has(rel)) return null;
  visiting.add(rel);
  const source = read(rel);
  let chain: string[] | null = null;
  if (!isClientModule(source)) {
    for (const record of importsOf(source)) {
      if (record.specifier === 'next/headers' && (record.names === '*' || record.names.includes('cookies'))) {
        chain = [rel, 'next/headers#cookies'];
        break;
      }
      const target = resolve(rel, record.specifier);
      if (!target) continue;
      if (isSessionModule(target)) {
        const hit = record.names === '*' ? '*' : record.names.find((name) => SESSION_FUNCTIONS.has(name));
        if (hit) {
          chain = [rel, `${SESSION_SERVER_MODULE}#${hit}`];
          break;
        }
        continue;
      }
      const inner = sessionChain(target, visiting);
      if (inner) {
        chain = [rel, ...inner];
        break;
      }
    }
  }
  visiting.delete(rel);
  memo.set(rel, chain);
  return chain;
}

/** app 아래 파일 경로를 URL 경로로 바꾼다. 경로 그룹은 지우고, 동적 세그먼트는 예시 값으로 채운다. */
function urlPathOf(rel: string): string {
  const segments = rel.split('/').slice(1, -1).filter((segment) => !/^\(.*\)$/.test(segment));
  const filled = segments.map((segment) => {
    if (segment === '[lang]') return 'ko';
    if (/^\[.*\]$/.test(segment)) return 'x';
    return segment;
  });
  return `/${filled.join('/')}`;
}

const SCREEN_FILE = /\/(page|layout|template|default)\.(ts|tsx)$/;
const screens = walk('app').filter((rel) => SCREEN_FILE.test(rel) && !rel.startsWith('app/api/'));

describe('member page inventory', () => {
  it('finds the known session-reading member pages (the scanner works)', () => {
    const readers = screens.filter((rel) => sessionChain(rel));
    expect(readers).toEqual(expect.arrayContaining([
      'app/[lang]/(mypage)/mypage/page.tsx',
      'app/[lang]/(mypage)/mypage/candy-history/page.tsx',
      'app/[lang]/(mypage)/mypage/recharge-history/page.tsx',
      'app/[lang]/(mypage)/mypage/vote-history/page.tsx',
    ]));
    expect(urlPathOf('app/[lang]/(mypage)/mypage/qna/[thread_id]/page.tsx')).toBe('/ko/mypage/qna/x');
    expect(urlPathOf('app/(bare)/ads/shortform/player/page.tsx')).toBe('/ads/shortform/player');
  });

  it('every page or layout that reads the session is a member or exempt path', () => {
    const offenders = screens
      .map((rel) => ({ rel, chain: sessionChain(rel), url: urlPathOf(rel) }))
      .filter(({ chain }) => chain !== null)
      .filter(({ rel }) => !(rel in PUBLIC_SESSION_EXCEPTIONS))
      .filter(({ url }) => agreementPathKind(url) === 'public')
      .map(({ rel, url, chain }) => `${rel} (${url}) reads the session via ${chain!.join(' -> ')}`);
    expect(offenders).toEqual([]);
  });

  it('every exception still exists, still reads the session, and is still a public path', () => {
    for (const [rel, reason] of Object.entries(PUBLIC_SESSION_EXCEPTIONS)) {
      expect(reason.length, rel).toBeGreaterThan(10);
      expect(existsSync(path.join(ROOT, rel)), rel).toBe(true);
      expect(sessionChain(rel), rel).not.toBeNull();
      expect(agreementPathKind(urlPathOf(rel)), rel).toBe('public');
    }
  });
});
