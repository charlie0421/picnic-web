// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readPortOneHostedChannels } from '@/lib/payment/portone-hosted/config';
import { openReviewWindow } from '@/lib/payment/portone-hosted/review-window';

const USER = '11111111-1111-4111-8111-111111111111';
const KEY = 'channel-key-test';
const channel = { credentialRef: 'kg', environment: 'TEST', bindingVersion: '1', merchant_id: 'kg', store_id: 'store-1', channel_id: 'ch',
  channelKey: KEY, checkoutFlow: 'PG_HOSTED_V1', payMethod: 'CARD', easyPayProvider: null, buyer: 'NAME_EMAIL_PHONE',
  productType: 'DIGITAL', virtualAccountValidHours: null, acceptsCheckout: true };
const mocks = vi.hoisted(() => ({ session: vi.fn(), isOpen: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createSupabaseServerClient: mocks.session }));
vi.mock('@/lib/payment/portone-hosted/runtime', () => ({ createPortOneHostedDependencies: () => ({ availability: { isOpen: mocks.isOpen } }) }));
vi.mock('@/lib/payment/availability', () => ({ PORTONE_HOSTED_CHECKOUT_ENABLED: true }));
const profile = { is_admin: false, is_super_admin: false };
function setup(actor: string | null = USER, active: typeof profile | null = profile, price = 1400) {
  const rows: Record<string, unknown> = { user_profiles: active, products: { product_name: 'STAR100', web_price_krw: price } };
  const from = vi.fn((name: string) => {
    if (!Object.hasOwn(rows, name)) throw Error('unexpected table');
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
      gt: vi.fn().mockReturnThis(), or: vi.fn().mockReturnThis(), maybeSingle: vi.fn(async () => ({ data: rows[name], error: null })) };
    return query;
  });
  // PICNIC-3353: 심사 계정이 필수 약관에 동의한 상태로 둔다.
  const rpc = async () => ({ data: { user_id: actor, agreed: true, terms: '2026-12-01T09:00:00.000Z',
    privacy: '2026-12-01T09:00:00.000Z' }, error: null });
  mocks.session.mockResolvedValue({ auth: { getUser: async () => ({ data: { user: actor ? { id: actor } : null }, error: null }) }, from, rpc });
  return from;
}
beforeEach(() => {
  vi.stubEnv('PORTONE_REVIEWER_USER_ID', USER);
  vi.stubEnv('PORTONE_REVIEW_TEST_CHANNEL_KEY', KEY);
  vi.stubEnv('PORTONE_HOSTED_CHANNELS', JSON.stringify([channel]));
  vi.stubEnv('PORTONE_HOSTED_SECRET__KG__TEST', 'server-secret');
  mocks.isOpen.mockResolvedValue(true);
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
describe('KG review checkout', () => {
  it('returns only the public TEST window settings, reading the displayed product without creating an order', async () => {
    const from = setup();
    expect(await openReviewWindow('STAR100', 1400)).toEqual({ storeId:'store-1', channelKey: KEY, totalAmount:1400,
      orderName:'STAR100', paymentId:expect.stringMatching(/^web_r_[0-9a-f]{32}$/) });
    expect(from.mock.calls.map(c=>c[0])).toEqual(['user_profiles','products']);
    expect(mocks.isOpen).toHaveBeenCalledWith('TEST');
  });
  it('refuses signed-out, different, missing and privileged profiles', async () => {
    for (const [actor,p] of [[null,profile],['another-user',profile],[USER,null],[USER,{...profile,is_admin:true}],
      [USER,{...profile,is_super_admin:true}]] as const) {
      const from = setup(actor,p);
      expect(await openReviewWindow('STAR100', 1400)).toBeNull();
      expect(from).not.toHaveBeenCalledWith('products');
    }
  });
  it('honors closed availability, a price change, and revoked reviewer access', async () => {
    setup(USER,profile,1700);
    expect(await openReviewWindow('STAR100',1400)).toBeNull();
    setup(); mocks.isOpen.mockResolvedValue(false);
    expect(await openReviewWindow('STAR100',1400)).toBeNull();
    vi.stubEnv('PORTONE_REVIEWER_USER_ID','');
    expect(await openReviewWindow('STAR100',1400)).toBeNull();
  });
  it('requires the pinned open digital TEST card channel', () => {
    for (const change of [{ environment: 'LIVE' },{acceptsCheckout:false},{channelKey:'other'},
      {payMethod:'TRANSFER'},{productType:'REAL'}]) {
      vi.stubEnv('PORTONE_HOSTED_SECRET__KG__LIVE','live-secret');
      vi.stubEnv('PORTONE_HOSTED_CHANNELS', JSON.stringify([{...channel,...change}]));
      expect(readPortOneHostedChannels().reviewCard(KEY)).toBeNull();
    }
  });
});
