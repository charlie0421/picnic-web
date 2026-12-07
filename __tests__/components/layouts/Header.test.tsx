import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';

const singlePortal = [
  { id: 'vote', path: '/vote', name: 'VOTE', isActive: true, should_login: false },
];

const multiplePortals = [
  { id: 'vote', path: '/vote', name: 'VOTE', isActive: true, should_login: false },
  { id: 'mypage', path: '/mypage', name: 'MYPAGE', isActive: false, should_login: false },
];

const mockUseMenu = vi.fn();
const mocks = vi.hoisted(() => ({ auth: { user: null as { id: string } | null, userProfile: null as { id: string } | null, isAuthenticated: false }, unread: vi.fn((_userId: string | null) => 0), load: vi.fn(async (_userId: string) => null) }));

vi.mock('@/hooks/useUnreadNotificationCount', () => ({ useUnreadNotificationCount: mocks.unread }));

vi.mock('@/hooks/useMenu', () => ({
  useMenu: () => mockUseMenu(),
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    ...mocks.auth,
    isLoading: false,
    loadUserProfile: mocks.load,
  }),
}));

vi.mock('@/hooks/useLocaleRouter', () => ({
  useLocaleRouter: () => ({
    currentLocale: 'en',
    extractLocaleFromPath: (p: string) => ({ locale: 'en', path: p }),
    getLocalizedPath: (p: string) => `/en${p}`,
    changeLocale: vi.fn(),
  }),
}));

vi.mock('@/contexts/GlobalLoadingContext', () => ({
  useGlobalLoading: () => ({
    isLoading: false,
    setIsLoading: vi.fn(),
    forceStopLoading: vi.fn(),
  }),
}));

vi.mock('@/hooks/useTranslations', () => ({
  useTranslations: () => ({
    tDynamic: (key: string) => '',
    translations: { nav: { menu: {} } },
  }),
}));

vi.mock('@/lib/supabase/auth-provider', () => ({
  useAuth: () => ({
    isAuthenticated: false,
    user: null,
    isLoading: false,
  }),
}));

vi.mock('@/hooks/useAuthGuard', () => ({
  useAuthGuard: () => ({ navigateWithAuth: vi.fn() }),
}));

vi.mock('@/components/ui/ProfileImageContainer', () => ({
  DefaultAvatar: () => <div data-testid="default-avatar" />,
  ProfileImageContainer: () => <div data-testid="profile-image" />,
}));

vi.mock('@/components/layouts/LanguageSelector', () => ({
  __esModule: true,
  default: () => <div data-testid="language-selector" />,
}));

vi.mock('@/components/client/NavigationLink', () => ({
  __esModule: true,
  default: ({ href, children, className, ...props }: any) => (
    <a href={href} className={className} {...props}>{children}</a>
  ),
}));

import Header from '@/components/layouts/Header';
import { clearProfileConfirmation, markProfileConfirmed } from '@/lib/supabase/auth-store-profile-confirmation';

describe('Header', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearProfileConfirmation();
    mocks.auth = { user: null, userProfile: null, isAuthenticated: false };
    mocks.unread.mockReturnValue(0);
    mockUseMenu.mockReturnValue({ isAdmin: false, portalMenuItems: singlePortal, activePortal: null });
  });

  it.each([
    ['a logged-in administrator', true, true, 'admin-1', 'admin-1', 'admin-1', 'admin-1'],
    ['a member', false, true, 'user-1', 'user-1', 'user-1', null],
    ['an administrator who is not logged in', true, false, 'admin-1', 'admin-1', 'admin-1', null],
    ['an administrator whose account is not known yet', true, true, null, 'admin-1', 'admin-1', null],
    ['a new account with the profile of the previous one', true, true, 'user-1', 'admin-1', 'admin-1', null],
    ['an account whose profile is not there yet', true, true, 'user-1', null, null, null],
    ['an administrator whose profile the API did not confirm', true, true, 'admin-1', 'admin-1', null, null],
    ['an administrator whose confirmation belongs to another account', true, true, 'admin-1', 'admin-1', 'user-1', null],
  ])('counts unread notifications for %s only as it should', (_label, isAdmin, isAuthenticated, id, profileId, confirmedId, asked) => {
    if (confirmedId) markProfileConfirmed(confirmedId);
    mocks.auth = { user: id ? { id } : null, userProfile: profileId ? { id: profileId } : null, isAuthenticated };
    mockUseMenu.mockReturnValue({ isAdmin, portalMenuItems: singlePortal, activePortal: null });
    render(<Header />);
    expect(mocks.unread.mock.calls.every(([userId]) => userId === asked)).toBe(true);
    expect(mocks.unread).toHaveBeenCalled();
  });

  // 재로드가 403·503 이면 저장소 상태는 그대로이고 확인 기록만 지워진다. 헤더는 그 변화로 다시 그려져야 한다.
  it('stops counting when the confirmation is cleared without a change of the auth state, and counts again after it is set again', () => {
    markProfileConfirmed('admin-1');
    mocks.auth = { user: { id: 'admin-1' }, userProfile: { id: 'admin-1' }, isAuthenticated: true };
    mockUseMenu.mockReturnValue({ isAdmin: true, portalMenuItems: singlePortal, activePortal: null });
    render(<Header />);
    expect(mocks.unread).toHaveBeenLastCalledWith('admin-1');

    act(() => { clearProfileConfirmation('admin-1'); });
    expect(mocks.unread).toHaveBeenLastCalledWith(null);

    act(() => { markProfileConfirmed('admin-1'); });
    expect(mocks.unread).toHaveBeenLastCalledWith('admin-1');
  });

  it.each([
    ['there is none', 'user-1', null, ['user-1']],
    ['it belongs to the previous account', 'user-1', 'admin-1', ['user-1']],
    ['it belongs to the account', 'user-1', 'user-1', []],
  ])('reads the profile when %s', (_label, id, profileId, loaded) => {
    mocks.auth = { user: { id }, userProfile: profileId ? { id: profileId } : null, isAuthenticated: true };
    const { rerender } = render(<Header />);
    rerender(<Header />);
    expect(mocks.load.mock.calls.map(([userId]) => userId)).toEqual(loaded);
  });

  it('reads no profile after the logout', () => {
    mocks.auth = { user: null, userProfile: { id: 'admin-1' }, isAuthenticated: false };
    render(<Header />);
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it('shows the number of unread notifications', () => {
    markProfileConfirmed('admin-1');
    mocks.auth = { user: { id: 'admin-1' }, userProfile: { id: 'admin-1' }, isAuthenticated: true };
    mocks.unread.mockReturnValue(120);
    mockUseMenu.mockReturnValue({ isAdmin: true, portalMenuItems: singlePortal, activePortal: null });
    render(<Header />);
    expect(screen.getAllByText('99+').length).toBeGreaterThan(0);
  });

  it('renders without crashing', () => {
    const { container } = render(<Header />);
    expect(container.querySelector('header')).toBeTruthy();
  });

  it('renders the logo', () => {
    render(<Header />);
    const logo = screen.getByAltText('logo');
    expect(logo).toBeInTheDocument();
  });

  it('renders navigation menu items when multiple portals exist', () => {
    mockUseMenu.mockReturnValue({ isAdmin: false, portalMenuItems: multiplePortals, activePortal: null });
    render(<Header />);
    expect(screen.getByText('VOTE')).toBeInTheDocument();
    expect(screen.getByText('MYPAGE')).toBeInTheDocument();
    const voteLink = screen.getByText('VOTE').closest('a');
    expect(voteLink).toHaveClass('text-blue-600');
  });

  it('포털이 VOTE 하나뿐이면 포털 선택 메뉴를 렌더하지 않는다', () => {
    render(<Header />);
    expect(screen.queryByText('VOTE')).toBeNull();
    expect(screen.queryByText('MYPAGE')).toBeNull();
  });

  it.each([
    ['로그인하지 않은 방문자', false, null],
    ['회원', false, { id: 'user-1' }],
    ['관리자', true, { id: 'admin-1' }],
  ])('%s에게 Beta 옆에 대시보드 링크를 표시한다', (_label, isAdmin, user) => {
    mocks.auth = { user, userProfile: user, isAuthenticated: !!user };
    mockUseMenu.mockReturnValue({ isAdmin, portalMenuItems: singlePortal, activePortal: null });
    render(<Header />);
    const link = screen.getByRole('link', { name: /KPOP 대시보드/ });
    expect(link).toHaveAttribute('href', '/ko/charts');
    expect(screen.getByText('Beta').nextElementSibling).toBe(link);
  });

  it('renders language selector', () => {
    render(<Header />);
    expect(screen.getByTestId('language-selector')).toBeInTheDocument();
  });

  it('renders link to home page for logo', () => {
    render(<Header />);
    const homeLink = screen.getByAltText('logo').closest('a');
    expect(homeLink).toHaveAttribute('href', '/');
  });

  it('renders header element with border', () => {
    const { container } = render(<Header />);
    const header = container.querySelector('header');
    expect(header).toHaveClass('border-b');
  });
});
