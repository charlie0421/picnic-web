import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const language = vi.hoisted(() => ({ current: 'en' }));

vi.mock('@/stores/languageStore', () => ({
  useLanguageStore: () => ({
    currentLanguage: language.current,
    t: (key: string) => key,
  }),
}));

vi.mock('@/hooks/useLocaleRouter', () => ({
  useLocaleRouter: () => ({
    getLocalizedPath: (path: string) => `/en${path}`,
    currentLocale: 'en',
  }),
}));

import Footer from '@/components/layouts/Footer';

describe('Footer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    language.current = 'en';
  });

  it('renders without crashing', () => {
    const { container } = render(<Footer />);
    expect(container.querySelector('footer')).toBeTruthy();
  });

  it('renders footer element', () => {
    const { container } = render(<Footer />);
    const footer = container.querySelector('footer');
    expect(footer).toBeInTheDocument();
  });

  it('renders copyright text', () => {
    render(<Footer />);
    expect(
      screen.getByText(/IconCasting Inc\. All rights reserved/),
    ).toBeInTheDocument();
  });

  it('renders Privacy Policy link', () => {
    render(<Footer />);
    expect(screen.getByText('Privacy Policy')).toBeInTheDocument();
    const link = screen.getByText('Privacy Policy').closest('a');
    expect(link).toHaveAttribute('href', '/en/privacy');
  });

  it('renders Terms of Service link', () => {
    render(<Footer />);
    expect(screen.getByText('Terms of Service')).toBeInTheDocument();
    const link = screen.getByText('Terms of Service').closest('a');
    expect(link).toHaveAttribute('href', '/en/terms');
  });

  it('renders company information in English by default', () => {
    render(<Footer />);
    expect(screen.getByText(/Company: IconCasting Inc/)).toBeInTheDocument();
  });

  it('renders address information', () => {
    render(<Footer />);
    expect(
      screen.getByText(/Address.*Goyang/),
    ).toBeInTheDocument();
  });

  it('renders contact information', () => {
    render(<Footer />);
    expect(screen.getByText(/Phone: 070-8058-9950/)).toBeInTheDocument();
  });

  // 전자상거래 법정 표기: 사업자 정보가 바뀌면 두 언어를 함께 고친다 (PICNIC-3337).
  it.each([
    [
      'ko',
      [
        '상호명: 주식회사 아이콘캐스팅 | 사업자등록번호: 715-88-02791 | 대표자명: 임범',
        '사업장주소지: 경기도 고양시 덕양구 고양대로 1415, 씨1213-1호(창조혁신캠퍼스성사)',
        '전화번호: 070-8058-9950 | 통신판매업번호: 제 2026-고양덕양구-2936 호',
      ],
    ],
    [
      'en',
      [
        'Company: IconCasting Inc. | Business Registration No: 715-88-02791 | CEO: Beom Lim',
        'Address: C1213-1, 1415 Goyang-daero, Deogyang-gu, Goyang-si, Gyeonggi-do, Korea',
        'Phone: 070-8058-9950 | E-commerce Registration No: 2026-Goyang-Deogyang-gu-2936',
      ],
    ],
  ])('shows the registered business details in %s', (lang, lines) => {
    language.current = lang;
    render(<Footer />);
    for (const line of lines) {
      expect(screen.getByText(line)).toBeInTheDocument();
    }
  });

  it('has border-t class', () => {
    const { container } = render(<Footer />);
    const footer = container.querySelector('footer');
    expect(footer).toHaveClass('border-t');
  });
});
