/**
 * PICNIC-3353 동의 화면 페이지. 검색 엔진에 노출하지 않고, 서버에서 세션을 읽지 않는 정적 셸이다.
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/client/auth/required-agreement/RequiredAgreementScreen', () => ({
  default: () => null,
}));

import RequiredAgreementPage, { metadata } from '@/app/[lang]/(auth)/required-agreement/page';

const SOURCE = fs.readFileSync(
  path.join(process.cwd(), 'app/[lang]/(auth)/required-agreement/page.tsx'),
  'utf8',
);

describe('required-agreement page', () => {
  it('검색 엔진이 색인하지 않는다', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it('서버 세션·요청 시점 API 를 쓰지 않는다', () => {
    expect(SOURCE).not.toMatch(/next\/headers|@\/lib\/supabase\/server|getServerUser|\bawait\b/);
    expect(typeof RequiredAgreementPage).toBe('function');
  });
});
