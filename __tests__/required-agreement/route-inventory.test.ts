// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROUTE_INVENTORY, type RouteKind } from '@/lib/required-agreement/route-inventory';

/**
 * PICNIC-3353 경로 분류표.
 * 미들웨어 matcher 가 /api 를 제외하므로 회원 API 는 각 핸들러가 직접 동의를 판정한다.
 * 새 경로나 서버 액션이 분류 없이 추가되면 여기서 실패한다.
 */
const ROOT = path.resolve(__dirname, '../..');
const GATE_CALL = 'requireAgreementForUser(';
const KINDS: readonly RouteKind[] = ['MEMBER', 'SETTLEMENT', 'SELF_RIGHTS', 'PUBLIC', 'INTERNAL'];
const SOURCE_DIRS = ['app', 'lib', 'components', 'hooks', 'utils', 'stores', 'contexts', 'config'];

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

// 파일 맨 앞(주석 제외)의 'use server' 지시문만 서버 액션 모듈로 본다.
function isServerActionModule(rel: string): boolean {
  const head = read(rel).replace(/^(?:\s+|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, '');
  return /^['"]use server['"]/.test(head);
}

const routeFiles = walk('app/api').filter((f) => f.endsWith('/route.ts')).sort();
const serverActionFiles = SOURCE_DIRS.flatMap(walk)
  .filter((f) => /\.(ts|tsx)$/.test(f) && isServerActionModule(f))
  .sort();
const entries = Object.entries(ROUTE_INVENTORY);

describe('필수 동의 경로 분류표', () => {
  it('파일 시스템에서 경로와 서버 액션을 찾는다(나열 자체의 회귀 방지)', () => {
    expect(routeFiles).toContain('app/api/vote/submit/route.ts');
    expect(routeFiles.length).toBeGreaterThanOrEqual(43);
    expect(serverActionFiles).toEqual(expect.arrayContaining(['app/actions/qna.ts', 'lib/payment/portone-hosted/review-window.ts']));
  });

  it('모든 app/api/**/route.ts 에 항목이 있다', () => {
    expect(routeFiles.filter((f) => !Object.hasOwn(ROUTE_INVENTORY, f))).toEqual([]);
  });

  it("모든 'use server' 모듈에 항목이 있다", () => {
    expect(serverActionFiles.filter((f) => !Object.hasOwn(ROUTE_INVENTORY, f))).toEqual([]);
  });

  it('없는 파일을 가리키는 항목이 없다', () => {
    const known = new Set([...routeFiles, ...serverActionFiles]);
    expect(entries.map(([key]) => key).filter((key) => !known.has(key))).toEqual([]);
  });

  it.each(entries)('%s: 분류와 이유가 있다', (_key, entry) => {
    expect(KINDS).toContain(entry.kind);
    expect(entry.reason.trim().length).toBeGreaterThan(0);
  });

  it.each(entries.filter(([, e]) => e.kind === 'MEMBER'))('%s: MEMBER 는 판정 함수를 부른다', (key, entry) => {
    const gateFile = entry.gateIn ?? key;
    expect(existsSync(path.join(ROOT, gateFile))).toBe(true);
    expect(read(gateFile)).toContain(GATE_CALL);
  });

  it.each(entries.filter(([, e]) => e.kind !== 'MEMBER'))('%s: MEMBER 가 아니면 판정 함수를 부르지 않는다', (key, entry) => {
    expect(entry.gateIn).toBeUndefined();
    expect(read(key)).not.toContain(GATE_CALL);
  });

  it('이미 정한 분류를 지킨다', () => {
    const kind = (key: string) => ROUTE_INVENTORY[key]?.kind;
    // 결제 정산 구간은 막지 않는다.
    expect(kind('app/api/payment/orders/[orderId]/portone/hosted/confirm/route.ts')).toBe('SETTLEMENT');
    expect(kind('app/api/payment/orders/[orderId]/portone/hosted/lookup/route.ts')).toBe('SETTLEMENT');
    expect(kind('app/api/payment/orders/[orderId]/portone/hosted/status/route.ts')).toBe('SETTLEMENT');
    expect(kind('app/api/payment/paypal/capture-order/route.ts')).toBe('SETTLEMENT');
    expect(kind('app/api/payment/portone/webhook/route.ts')).toBe('SETTLEMENT');
    expect(kind('app/api/payment/portone/verify/route.ts')).toBe('SETTLEMENT');
    expect(kind('app/api/payment/portone/callback/route.ts')).toBe('SETTLEMENT');
    expect(kind('app/api/payment/toss/result/route.ts')).toBe('SETTLEMENT');
    // 결제 시작 구간은 막는다.
    expect(kind('app/api/payment/orders/route.ts')).toBe('MEMBER');
    expect(kind('app/api/payment/orders/[orderId]/portone/hosted/checkout/route.ts')).toBe('MEMBER');
    expect(kind('app/api/payment/paypal/create-order/route.ts')).toBe('MEMBER');
    expect(kind('lib/payment/portone-hosted/review-window.ts')).toBe('MEMBER');
    // D7, D8
    expect(kind('app/api/user/profile/route.ts')).toBe('MEMBER');
    expect(kind('app/api/qna/messages/route.ts')).toBe('MEMBER');
    expect(kind('app/actions/qna.ts')).toBe('MEMBER');
    expect(kind('app/api/vote/submit/route.ts')).toBe('MEMBER');
    // 캠페인 분기가 회원 세션으로 비공개 캠페인 자료를 받는 혼합 경로다.
    expect(kind('app/api/kpop-chart/fandom/route.ts')).toBe('MEMBER');
  });

  it('/api/auth/* 는 모두 본인 권리 경로다', () => {
    const auth = routeFiles.filter((f) => f.startsWith('app/api/auth/'));
    expect(auth.length).toBeGreaterThan(0);
    expect(auth.filter((f) => ROUTE_INVENTORY[f]?.kind !== 'SELF_RIGHTS')).toEqual([]);
  });
});
