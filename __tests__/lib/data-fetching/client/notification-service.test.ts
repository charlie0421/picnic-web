import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  NotificationInboxService,
  getLocalizedText,
} from '@/lib/data-fetching/client/notification-service';

// Mock Supabase client
const mockFrom = vi.fn();
const mockSelect = vi.fn();
const mockEq = vi.fn();
const mockOrder = vi.fn();
const mockLimit = vi.fn();
const mockUpdate = vi.fn();
const mockGetUser = vi.fn();

vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({
    auth: {
      getUser: mockGetUser,
    },
    from: mockFrom,
  }),
}));

// Helper to set up chain mocks
function setupChain(data: any, error: any = null, count: number | null = null) {
  const chain: any = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnValue({ data, error, count }),
    update: vi.fn().mockReturnThis(),
  };
  return chain;
}

describe('getLocalizedText', () => {
  it('returns text for current language', () => {
    expect(getLocalizedText({ ko: '한국어', en: 'English' }, 'ko')).toBe('한국어');
  });

  it('returns text for en language', () => {
    expect(getLocalizedText({ ko: '한국어', en: 'English' }, 'en')).toBe('English');
  });

  it('falls back to ko when current language is missing', () => {
    expect(getLocalizedText({ ko: '한국어', en: 'English' }, 'ja')).toBe('한국어');
  });

  it('falls back to en when ko is also missing', () => {
    expect(getLocalizedText({ en: 'English' } as any, 'ja')).toBe('English');
  });

  it('falls back to first value when ko and en are missing', () => {
    expect(getLocalizedText({ ja: '日本語' } as any, 'zh')).toBe('日本語');
  });

  it('returns empty string for empty object', () => {
    expect(getLocalizedText({}, 'ko')).toBe('');
  });

  it('defaults to ko when no currentLang provided', () => {
    expect(getLocalizedText({ ko: '기본', en: 'Default' })).toBe('기본');
  });
});

// normalizeMultilangField is tested indirectly through fetchNotifications transform tests above and below.

describe('NotificationInboxService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  describe('fetchNotifications', () => {
    it('returns empty array when user is not logged in and broadcast query fails', async () => {
      mockGetUser.mockResolvedValue({ data: { user: null } });

      const broadcastChain = setupChain(null, { message: 'error' });
      mockFrom.mockReturnValue(broadcastChain);

      const result = await NotificationInboxService.fetchNotifications();
      expect(result).toEqual([]);
    });

    it('fetches and merges user and broadcast notifications', async () => {
      mockGetUser.mockResolvedValue({
        data: {
          user: { id: 'user-1' },
        },
      });

      const userRows = [
        {
          id: 1,
          user_id: 'user-1',
          title: { ko: 'User Title', en: 'User Title' },
          body: { ko: 'User Body', en: 'User Body' },
          data: null,
          action_url: '/test',
          type: 'info',
          is_read: false,
          created_at: '2024-01-02T00:00:00Z',
          read_at: null,
        },
      ];

      const broadcastRows = [
        {
          id: 2,
          title: { ko: 'Broadcast Title', en: 'Broadcast Title' },
          body: { ko: 'Broadcast Body', en: 'Broadcast Body' },
          data: null,
          action_url: '/broadcast',
          type: 'announcement',
          created_at: '2024-01-01T00:00:00Z',
        },
      ];

      // First call: user_notifications, Second call: broadcast_notifications
      const userChain = setupChain(userRows);
      const broadcastChain = setupChain(broadcastRows);

      let callCount = 0;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'user_notifications') return userChain;
        if (table === 'broadcast_notifications') return broadcastChain;
        return userChain;
      });

      const result = await NotificationInboxService.fetchNotifications();

      expect(result.length).toBe(2);
      // Should be sorted by created_at desc (user notification is newer)
      expect(result[0].id).toBe(1);
      expect(result[1].id).toBe(2);
    });

    it('applies pagination with from and limit', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });

      const rows = Array.from({ length: 5 }, (_, i) => ({
        id: i + 1,
        user_id: 'user-1',
        title: `Title ${i}`,
        body: `Body ${i}`,
        data: null,
        action_url: null,
        type: 'default',
        is_read: false,
        created_at: `2024-01-0${5 - i}T00:00:00Z`,
        read_at: null,
      }));

      const userChain = setupChain(rows);
      const broadcastChain = setupChain([]);

      mockFrom.mockImplementation((table: string) => {
        if (table === 'user_notifications') return userChain;
        return broadcastChain;
      });

      const result = await NotificationInboxService.fetchNotifications({ from: 1, limit: 2 });
      expect(result.length).toBe(2);
    });

    it('handles user notification query error gracefully', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });

      const userChain = setupChain(null, { message: 'DB error' });
      const broadcastChain = setupChain([]);

      mockFrom.mockImplementation((table: string) => {
        if (table === 'user_notifications') return userChain;
        return broadcastChain;
      });

      const result = await NotificationInboxService.fetchNotifications();
      expect(result).toEqual([]);
    });

    it('handles broadcast notification query error gracefully', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });

      const userChain = setupChain([]);
      const broadcastChain = setupChain(null, { message: 'DB error' });

      mockFrom.mockImplementation((table: string) => {
        if (table === 'user_notifications') return userChain;
        return broadcastChain;
      });

      const result = await NotificationInboxService.fetchNotifications();
      expect(result).toEqual([]);
    });

    it('handles exception during fetch gracefully', async () => {
      mockGetUser.mockRejectedValue(new Error('Auth error'));

      const result = await NotificationInboxService.fetchNotifications();
      expect(result).toEqual([]);
    });

    it('handles string title (normalizeMultilangField converts to object)', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });

      const userRows = [
        {
          id: 1,
          user_id: 'user-1',
          title: 'Simple string title',
          body: 'Simple string body',
          data: { custom: 'data' },
          action_url: '/test',
          type: null,
          is_read: true,
          created_at: '2024-01-01T00:00:00Z',
          read_at: '2024-01-02T00:00:00Z',
        },
      ];

      const userChain = setupChain(userRows);
      const broadcastChain = setupChain([]);

      mockFrom.mockImplementation((table: string) => {
        if (table === 'user_notifications') return userChain;
        return broadcastChain;
      });

      const result = await NotificationInboxService.fetchNotifications();
      expect(result[0].title).toEqual({ ko: 'Simple string title', en: 'Simple string title' });
      expect(result[0].type).toBe('default'); // null type falls back to 'default'
      expect(result[0].data).toEqual({ custom: 'data' });
    });

    it('handles JSON string title', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });

      const userRows = [
        {
          id: 1,
          user_id: 'user-1',
          title: '{"ko": "JSON 제목", "en": "JSON Title"}',
          body: null,
          data: null,
          action_url: null,
          type: 'default',
          is_read: false,
          created_at: '2024-01-01T00:00:00Z',
          read_at: null,
        },
      ];

      const userChain = setupChain(userRows);
      const broadcastChain = setupChain([]);

      mockFrom.mockImplementation((table: string) => {
        if (table === 'user_notifications') return userChain;
        return broadcastChain;
      });

      const result = await NotificationInboxService.fetchNotifications();
      expect(result[0].title).toEqual({ ko: 'JSON 제목', en: 'JSON Title' });
    });

    it('handles null title and body (normalizeMultilangField returns defaults)', async () => {
      mockGetUser.mockResolvedValue({ data: { user: null } });

      const broadcastRows = [
        {
          id: 1,
          title: null,
          body: null,
          data: null,
          action_url: null,
          type: null,
          created_at: '2024-01-01T00:00:00Z',
        },
      ];

      const broadcastChain = setupChain(broadcastRows);
      mockFrom.mockReturnValue(broadcastChain);

      const result = await NotificationInboxService.fetchNotifications();
      expect(result[0].title).toEqual({ ko: '', en: '' });
      expect(result[0].body).toEqual({ ko: '', en: '' });
    });

    it('sorts by created_at desc and uses id as tiebreaker', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });

      const userRows = [
        {
          id: 1,
          user_id: 'user-1',
          title: 'A',
          body: 'A',
          data: null,
          action_url: null,
          type: 'default',
          is_read: false,
          created_at: '2024-01-01T00:00:00Z',
          read_at: null,
        },
        {
          id: 3,
          user_id: 'user-1',
          title: 'C',
          body: 'C',
          data: null,
          action_url: null,
          type: 'default',
          is_read: false,
          created_at: '2024-01-01T00:00:00Z',
          read_at: null,
        },
      ];

      const userChain = setupChain(userRows);
      const broadcastChain = setupChain([]);

      mockFrom.mockImplementation((table: string) => {
        if (table === 'user_notifications') return userChain;
        return broadcastChain;
      });

      const result = await NotificationInboxService.fetchNotifications();
      // Same created_at, higher id first
      expect(result[0].id).toBe(3);
      expect(result[1].id).toBe(1);
    });

    it('handles user_notifications query throwing an exception', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });

      const userChain = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockRejectedValue(new Error('Query error')),
      };
      const broadcastChain = setupChain([]);

      mockFrom.mockImplementation((table: string) => {
        if (table === 'user_notifications') return userChain;
        return broadcastChain;
      });

      const result = await NotificationInboxService.fetchNotifications();
      expect(result).toEqual([]);
    });

    it('handles broadcast query throwing an exception', async () => {
      mockGetUser.mockResolvedValue({ data: { user: null } });

      const broadcastChain = {
        select: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockRejectedValue(new Error('Broadcast query error')),
      };

      mockFrom.mockReturnValue(broadcastChain);

      const result = await NotificationInboxService.fetchNotifications();
      expect(result).toEqual([]);
    });

    it('handles invalid JSON string in title field', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });

      const userRows = [
        {
          id: 1,
          user_id: 'user-1',
          title: '{invalid json',
          body: '[also invalid',
          data: null,
          action_url: null,
          type: 'default',
          is_read: false,
          created_at: '2024-01-01T00:00:00Z',
          read_at: null,
        },
      ];

      const userChain = setupChain(userRows);
      const broadcastChain = setupChain([]);

      mockFrom.mockImplementation((table: string) => {
        if (table === 'user_notifications') return userChain;
        return broadcastChain;
      });

      const result = await NotificationInboxService.fetchNotifications();
      // Invalid JSON should fall back to treating it as a plain string
      expect(result[0].title).toEqual({ ko: '{invalid json', en: '{invalid json' });
    });
  });

  describe('fetchNotifications — 확인한 회원의 신호·토큰(D12)', () => {
    // 두 조회 모두 abortSignal·setHeader 를 받는지 기록한다.
    function pinnableChain(rows: unknown[]) {
      const calls = { abortSignal: [] as AbortSignal[], setHeader: [] as [string, string][] };
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        limit: () => builder,
        abortSignal: (signal: AbortSignal) => { calls.abortSignal.push(signal); return builder; },
        setHeader: (name: string, value: string) => { calls.setHeader.push([name, value]); return builder; },
        then: (done: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(done),
      };
      return { builder, calls };
    }

    it('개인 알림과 방송 알림에 같은 신호와 Authorization 을 싣는다', async () => {
      const personal = pinnableChain([]);
      const broadcast = pinnableChain([]);
      mockFrom.mockImplementation((table: string) => (table === 'user_notifications' ? personal.builder : broadcast.builder));
      const signal = new AbortController().signal;
      await NotificationInboxService.fetchNotifications({ userId: 'user-1', signal, authorization: 'Bearer token-user-1' });
      expect(personal.calls.abortSignal).toEqual([signal]);
      expect(personal.calls.setHeader).toEqual([['Authorization', 'Bearer token-user-1']]);
      expect(broadcast.calls.abortSignal).toEqual([signal]);
      expect(broadcast.calls.setHeader).toEqual([['Authorization', 'Bearer token-user-1']]);
      expect(mockGetUser).not.toHaveBeenCalled();
    });

    it('방송 알림 조회 중 중단되면 경고를 남기지 않고 빈 목록을 준다', async () => {
      const controller = new AbortController();
      const personal = pinnableChain([]);
      const broadcast: any = {
        select: () => broadcast,
        order: () => broadcast,
        limit: () => broadcast,
        abortSignal: () => broadcast,
        setHeader: () => broadcast,
        then: (done: (value: unknown) => unknown) => {
          controller.abort();
          return Promise.resolve({ data: null, error: { message: 'AbortError' } }).then(done);
        },
      };
      mockFrom.mockImplementation((table: string) => (table === 'user_notifications' ? personal.builder : broadcast));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const result = await NotificationInboxService.fetchNotifications({
        userId: 'user-1',
        signal: controller.signal,
        authorization: 'Bearer token-user-1',
      });
      expect(result).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('markAsRead', () => {
    it('marks notification as read successfully', async () => {
      const updateChain = {
        update: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnValue({ error: null }),
      };

      mockFrom.mockReturnValue(updateChain);

      const result = await NotificationInboxService.markAsRead(1);
      expect(result).toBe(true);
    });

    it('returns false when update fails with error', async () => {
      const updateChain = {
        update: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnValue({ error: { message: 'Update failed' } }),
      };

      mockFrom.mockReturnValue(updateChain);

      const result = await NotificationInboxService.markAsRead(1);
      expect(result).toBe(false);
    });

    it('returns false when exception occurs', async () => {
      mockFrom.mockImplementation(() => {
        throw new Error('Connection error');
      });

      const result = await NotificationInboxService.markAsRead(1);
      expect(result).toBe(false);
    });
  });

  describe('getUnreadCount', () => {
    const answer = (result: { count: number | null; error: unknown }) => {
      const builder: any = {
        then: (done: (value: typeof result) => unknown) => Promise.resolve(result).then(done),
      };
      const abortSignal = vi.fn((_signal: AbortSignal) => builder);
      const setHeader = vi.fn((_name: string, _value: string) => builder);
      builder.abortSignal = abortSignal;
      builder.setHeader = setHeader;
      const second = vi.fn(() => builder);
      const first = vi.fn(() => ({ eq: second }));
      const select = vi.fn(() => ({ eq: first }));
      mockFrom.mockReturnValue({ select });
      return { select, first, second, abortSignal, setHeader };
    };

    it('counts the unread rows of the given user, and asks the auth server nothing', async () => {
      const { select, first, second } = answer({ count: 5, error: null });
      expect(await NotificationInboxService.getUnreadCount('user-1')).toBe(5);
      expect(mockFrom).toHaveBeenCalledWith('user_notifications');
      expect(select).toHaveBeenCalledWith('*', { count: 'exact', head: true });
      expect(first).toHaveBeenCalledWith('user_id', 'user-1');
      expect(second).toHaveBeenCalledWith('is_read', false);
      expect(mockGetUser).not.toHaveBeenCalled();
    });

    it('can be cancelled, and a cancelled count is not a warning', async () => {
      const { abortSignal } = answer({ count: null, error: { message: 'AbortError: The user aborted a request.' } });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const cancel = new AbortController();
      cancel.abort();
      expect(await NotificationInboxService.getUnreadCount('user-1', { signal: cancel.signal, authorization: 'Bearer t' })).toBe(0);
      expect(abortSignal).toHaveBeenCalledWith(cancel.signal);
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('pins the given Authorization of the confirmed member (D12)', async () => {
      const { abortSignal, setHeader } = answer({ count: 2, error: null });
      const request = { signal: new AbortController().signal, authorization: 'Bearer token-user-1' };
      expect(await NotificationInboxService.getUnreadCount('user-1', request)).toBe(2);
      expect(abortSignal).toHaveBeenCalledWith(request.signal);
      expect(setHeader).toHaveBeenCalledWith('Authorization', 'Bearer token-user-1');
    });

    it.each([['an error', { count: null, error: { message: 'Count error' } }], ['no rows', { count: null, error: null }]])('returns 0 on %s', async (_label, result) => {
      answer(result);
      expect(await NotificationInboxService.getUnreadCount('user-1')).toBe(0);
    });

    it('returns 0 on an exception', async () => {
      mockFrom.mockImplementation(() => { throw new Error('offline'); });
      expect(await NotificationInboxService.getUnreadCount('user-1')).toBe(0);
    });
  });
});
