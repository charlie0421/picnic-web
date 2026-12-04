import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import TermsPage from '@/app/[lang]/(main)/terms/page';
import StarCandyRefundTermsPage from '@/app/[lang]/(main)/terms/star-candy-refunds/page';

const getPolicy = vi.hoisted(() => vi.fn());

vi.mock('@/lib/data-fetching/server/policy-service', () => ({
  getPolicy,
}));

afterEach(() => { cleanup(); getPolicy.mockReset(); });

describe.each([
  { lang: 'ko', name: '웹 별사탕 환불 안내', unused: /7일 이내.*전액 취소/, used: /일부라도 사용하면.*단순 변심/,
    expiry: /자동 만료된 보너스는 사용량에 포함하지 않습니다/, deadline: /청약철회 기간이 지나면 단순 변심에 따른 전액 취소가 제한될 수 있습니다/,
    exceptions: /이중 결제.*미지급/, contact: '고객센터 1:1 문의' },
  { lang: 'en', name: 'Web star candy refunds', unused: /full cancellation within 7 days/, used: /use any.*change of mind/i,
    expiry: /an unused bonus that expires automatically does not count as used/i, deadline: /after the withdrawal period.*full cancellation for a change of mind/i,
    exceptions: /duplicate charges.*missing/i, contact: 'Contact customer support' },
])('Terms refund policy ($lang)', ({ lang, name, unused, used, expiry, deadline, exceptions, contact }) => {
  it('adds card refund eligibility and legal exceptions to the existing terms', async () => {
    getPolicy.mockResolvedValue('## PICNIC');
    render(await TermsPage({ params: Promise.resolve({ lang }) }));

    expect(screen.getByRole('heading', { name: 'PICNIC' })).toBeVisible();
    const section = screen.getByRole('region', { name });
    expect(section).toHaveAttribute('id', 'star-candy-refunds');
    expect(within(section).getByText(unused)).toBeVisible();
    expect(within(section).getByText(used)).toBeVisible();
    expect(within(section).getByText(expiry)).toBeVisible();
    expect(within(section).getByText(deadline)).toBeVisible();
    expect(within(section).getByText(exceptions)).toBeVisible();
    expect(within(section).getByRole('link', { name: contact })).toHaveAttribute('href', `/${lang}/mypage/qna/new`);
  });

  it('serves the refund terms linked at checkout without a policy database row', async () => {
    getPolicy.mockResolvedValue(null);
    render(await StarCandyRefundTermsPage({ params: Promise.resolve({ lang }) }));

    expect(screen.getByRole('heading', { name, level: 1 })).toBeVisible();
    const section = within(screen.getByRole('region', { name }));
    expect(section.getByText(used)).toBeVisible();
    expect(section.getByText(expiry)).toBeVisible();
    expect(section.getByText(deadline)).toBeVisible();
    expect(section.getByRole('link', { name: contact })).toHaveAttribute('href', `/${lang}/mypage/qna/new`);
    expect(getPolicy).not.toHaveBeenCalled();
  });
});
