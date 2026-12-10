import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const getServerUserMock = vi.fn();
const singleMock = vi.fn();
const rpcMock = vi.fn();

vi.mock('@/lib/supabase/server', () => ({
  isWithdrawnUser: async () => false,
  createSupabaseServerClient: vi.fn(async () => ({
    from: () => ({ select: () => ({ eq: () => ({ single: singleMock }) }) }),
    // PICNIC-3353: 동의 상태 RPC 는 요청 사용자가 동의한 것으로 답한다. 그 밖의 rpc 는 기존 모의로 보낸다.
    rpc: async (name: string, ...args: unknown[]) =>
      name === 'get_required_agreement_status'
        ? {
            data: { user_id: (await getServerUserMock())?.id, agreed: true,
              terms: '2026-12-01T09:00:00.000Z', privacy: '2026-12-01T09:00:00.000Z' },
            error: null,
          }
        : rpcMock(name, ...args),
  })),
  getServerUser: () => getServerUserMock(),
}));

import { GET } from '@/app/api/user/wallet/history/route';

function makeRequest() {
  return new NextRequest('http://localhost/api/user/wallet/history?currency=STAR_CANDY&limit=20');
}

describe('GET /api/user/wallet/history 관리자 정책', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rpcMock.mockResolvedValue({ data: { items: [], total_count: '0', next_cursor: null, snapshot_at: null }, error: null });
  });

  it('비로그인 401', async () => {
    getServerUserMock.mockResolvedValue(null);
    const res = await GET(makeRequest());
    expect(res.status).toBe(401);
  });

  it('일반 사용자(관리자 아님) 403', async () => {
    getServerUserMock.mockResolvedValue({ id: 'user-1' });
    singleMock.mockResolvedValue({ data: { is_admin: false, is_super_admin: false }, error: null });
    const res = await GET(makeRequest());
    expect(res.status).toBe(403);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it('관리자는 200', async () => {
    getServerUserMock.mockResolvedValue({ id: 'admin-1' });
    singleMock.mockResolvedValue({ data: { is_admin: true, is_super_admin: false }, error: null });
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
  });

  it('super admin 도 200', async () => {
    getServerUserMock.mockResolvedValue({ id: 'super-1' });
    singleMock.mockResolvedValue({ data: { is_admin: false, is_super_admin: true }, error: null });
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
  });
});
