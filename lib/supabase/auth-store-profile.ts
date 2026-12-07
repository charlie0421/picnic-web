'use client';

/**
 * auth-store-profile.ts — 로그아웃 및 프로필 로드 로직
 *
 * signOut / loadUserProfile 구현을 AuthStore 본체에서 분리한 모듈입니다.
 * AuthStoreAccessor 를 통해 AuthStore 내부 상태에 접근합니다.
 */

import { UserProfiles } from '@/types/interfaces';
import { debugLog, type AuthStoreAccessor } from './auth-store-types';
import { REQUIRED_AGREEMENT_UNAVAILABLE_CODE } from '@/lib/required-agreement/handle-required-agreement';
import {
  clearProfileConfirmation,
  getProfileConfirmationEpoch,
  markProfileConfirmed,
} from './auth-store-profile-confirmation';

// 서버가 세션을 거절한 401 의 code(lib/required-agreement/server.ts).
const UNAUTHORIZED_CODE = 'UNAUTHORIZED';

// ─── signOut ────────────────────────────────────────────

export async function signOutImpl(store: AuthStoreAccessor): Promise<void> {
  const supabaseClient = store.getSupabaseClient();
  if (!supabaseClient) return;

  try {
    debugLog('🔄 [AuthStore] 로그아웃 시작');
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store'
      });
    } catch (e) {
      console.warn('[AuthStore] 서버 로그아웃 API 실패(무시):', e);
    }

    const { error } = await supabaseClient.auth.signOut({ scope: 'global' });

    if (error) {
      console.error('❌ [AuthStore] 로그아웃 에러:', error);
    } else {
      debugLog('✅ [AuthStore] 로그아웃 완료, 클라이언트 상태 초기화');
      try {
        try {
          const before = { picnic_last_login: localStorage.getItem('picnic_last_login') };
          debugLog('🧪 [AuthStore.signOut] before LS cleanup snapshot:', before);
        } catch {}

        const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
        const projectId = supabaseUrl ? supabaseUrl.split('.')[0]?.split('://')[1] : '';
        const explicitKeys = [
          'auth_session_active','auth_provider','auth_timestamp','auth_success',
          'supabase.auth.token','supabase.auth.expires_at','supabase.auth.refresh_token',
          'sb-auth-token','loginRedirectUrl','redirectUrl','auth_return_url'
        ];
        explicitKeys.forEach(k => { try { localStorage.removeItem(k); } catch {} });
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const key = localStorage.key(i);
          if (key && (key.includes('sb-') || key.includes('supabase') || key.includes('auth'))) {
            try { localStorage.removeItem(key); } catch {}
          }
        }
        try { sessionStorage.removeItem('redirectUrl'); } catch {}
        try { document.cookie = 'auth_return_url=; Max-Age=0; Path=/; SameSite=Lax'; } catch {}
        if (projectId) {
          const names = [
            `sb-${projectId}-auth-token`,'sb-auth-token','supabase-auth-token','sb-api-auth-token'
          ];
          names.forEach(n => {
            try {
              document.cookie = `${n}=; Max-Age=0; Path=/;`;
            } catch {}
          });
        }

        try {
          const after = { picnic_last_login: localStorage.getItem('picnic_last_login') };
          debugLog('🧪 [AuthStore.signOut] after LS cleanup snapshot:', after);
        } catch {}
      } catch {}
      store.updateState({
        session: null,
        user: null,
        userProfile: null,
        isAuthenticated: false,
        isLoading: false,
        isInitialized: true,
        signOut: store.getSignOutFn(),
        loadUserProfile: store.getLoadUserProfileFn(),
      });
    }
  } catch (error) {
    console.error('❌ [AuthStore] 로그아웃 예외:', error);
  }
}

// ─── loadUserProfile ────────────────────────────────────

function isCurrentUser(store: AuthStoreAccessor, userId: string): boolean {
  return store.getState().user?.id === userId;
}

// 진행 중인 로드가 시작된 세션 세대. 세대가 바뀐 뒤의 로드는 그 요청을 재사용하지 않는다(그 답은 버려진다).
const profileLoadEpochs = new WeakMap<Promise<UserProfiles | null>, number>();

export async function loadUserProfileImpl(store: AuthStoreAccessor, userId: string): Promise<UserProfiles | null> {
  const currentState = store.getState();
  if (!currentState.isAuthenticated || !currentState.user || currentState.user.id !== userId) {
    if (process.env.NODE_ENV === 'development') {
      debugLog('⏭️  [AuthStore] loadUserProfile 건너뜀:', {
        isAuthenticated: currentState.isAuthenticated,
        hasUser: !!currentState.user,
        requestedUserId: userId?.substring(0, 8) + '...',
        currentUserId: currentState.user?.id?.substring(0, 8) + '...'
      });
    }
    return null;
  }

  const profileLoadPromises = store.getProfileLoadPromises();
  const cachedPromise = profileLoadPromises.get(userId);
  if (cachedPromise && profileLoadEpochs.get(cachedPromise) === getProfileConfirmationEpoch()) {
    if (process.env.NODE_ENV === 'development') {
      debugLog('⏳ [AuthStore] 프로필 로딩 Promise 재사용:', {
        userId: userId.substring(0, 8) + '...',
      });
    }
    return cachedPromise;
  }

  // 이번 로드가 API 성공으로 끝났는지. 아니면 이 사용자의 확인 기록을 지운다(D12).
  let confirmed = false;
  // 요청을 보내기 전의 세션 세대. 저장된 토큰 경로는 로그아웃·다른 사용자의 로그인에도 저장소 사용자가
  // 그대로라, 사용자 대조만으로는 그사이 바뀐 세션의 늦은 200 을 막지 못한다.
  const sessionEpoch = getProfileConfirmationEpoch();
  const sessionChanged = () => getProfileConfirmationEpoch() !== sessionEpoch;
  const loadPromise = (async () => {
    try {
      debugLog('🔍 [AuthStore] API를 통한 프로필 조회 시작:', { userId: userId.substring(0, 8) + '...' });

      const response = await fetch('/api/user/profile', {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => null);
        console.warn('⚠️ [AuthStore] API 프로필 조회 실패:', {
          status: response.status,
          statusText: response.statusText,
          error: errorData
        });

        if (response.status === 404 || response.status === 403) {
          return null;
        }

        // 동의 관문의 거절(D12)에는 개발 환경 가짜 프로필도 만들지 않는다. 프로필이 있으면 회원 동작이 시작된다.
        const refusalCode = (errorData as { code?: unknown } | null)?.code;
        if (refusalCode === REQUIRED_AGREEMENT_UNAVAILABLE_CODE || refusalCode === UNAUTHORIZED_CODE) {
          return null;
        }

        throw new Error(`API 응답 실패: ${response.status} ${response.statusText}`);
      }

      const data = await response.json();

      if (!data.success || !data.user) {
        console.warn('⚠️ [AuthStore] API 응답에서 사용자 정보 없음:', data);
        return null;
      }

      const userProfile: UserProfiles = {
        id: data.user.id,
        email: data.user.email,
        nickname: data.user.name,
        avatar_url: data.user.avatar_url,
        country_code: data.user.country_code ?? null,
        star_candy: data.user.star_candy || 0,
        star_candy_bonus: data.user.star_candy_bonus || 0,
        // 잔액 표시는 get_wallet_summary(RPC) 가 담당한다. 이 프로필 필드는
        // /api/user/profile 이 선택하지 않으므로 항상 0 으로 남는다.
        cotton_candy: data.user.cotton_candy ?? 0,
        jma_candy: data.user.jma_candy ?? 0,
        is_admin: data.user.is_admin || false,
        is_super_admin: data.user.is_super_admin || false,
        created_at: data.user.created_at,
        updated_at: data.user.updated_at,
        last_ip: data.user.last_ip ?? null,
        language: data.user.language ?? null,
        birth_date: null,
        birth_time: null,
        deleted_at: data.user.deleted_at ?? null,
        gender: null,
        open_ages: false,
        open_gender: false
      };

      // 응답을 기다리는 사이 저장소의 사용자가 바뀌었으면 결과를 버린다.
      // 이전 사용자를 기록·저장하거나, 탈퇴 처리로 지금 사용자를 로그아웃시키지 않기 위해서다.
      // 응답 전에 세션이 이 사용자에게서 떠났으면(로그아웃·다른 사용자) 상태도 기록도 바꾸지 않는다.
      if (!isCurrentUser(store, userId) || sessionChanged()) return null;

      // 탈퇴(soft delete) 처리된 계정은 즉시 로그아웃 후 로그인 페이지로 이동
      if (userProfile.deleted_at) {
        console.warn('🗑️ [AuthStore] 탈퇴 계정 감지 - 강제 로그아웃 처리:', {
          userId: userProfile.id?.substring(0, 8) + '...',
          deleted_at: userProfile.deleted_at,
        });

        try {
          await store.getSignOutFn()();
        } catch (signOutError) {
          console.warn('⚠️ [AuthStore] 탈퇴 계정 강제 로그아웃 중 오류:', signOutError);
        }

        if (typeof window !== 'undefined') {
          // 현재 pathname 에서 lang prefix 추출 (없으면 'en' 기본값)
          const langMatch = window.location.pathname.match(
            /^\/([a-z]{2}(-[a-z]{2})?)(?=\/|$)/i,
          );
          const lang = langMatch ? langMatch[1].toLowerCase() : 'en';
          const targetPath = `/${lang}/login`;
          const alreadyOnLogin =
            window.location.pathname === targetPath ||
            window.location.pathname === '/login';
          if (!alreadyOnLogin) {
            window.location.replace(`${targetPath}?error=withdrawn`);
          }
        }

        return null;
      }

      debugLog('✅ [AuthStore] API를 통한 프로필 조회 성공:', {
        id: userProfile.id?.substring(0, 8) + '...',
        nickname: userProfile.nickname,
        email: userProfile.email,
        hasAvatar: !!userProfile.avatar_url,
        is_admin: userProfile.is_admin,
        is_super_admin: userProfile.is_super_admin,
        star_candy: userProfile.star_candy
      });

      // 상태를 바꾸기 전에 기록해 구독자가 같은 시점에 확인된 프로필을 본다.
      if (userProfile.id === userId) {
        markProfileConfirmed(userId);
        confirmed = true;
      }
      store.updateState({
        ...store.getState(),
        userProfile,
      });

      return userProfile;
    } catch (error) {
      console.error('❌ [AuthStore] API 프로필 조회 예외:', error);
      // 아래 가짜 프로필이 이전의 확인 기록을 물려받지 않게 먼저 지운다. 세대가 바뀌었으면 지금 기록은 뒤의 로드 것이다.
      if (!sessionChanged()) clearProfileConfirmation(userId);

      if (process.env.NODE_ENV === 'development') {
        debugLog('🔧 [AuthStore] 개발환경 - 기본 프로필 fallback');

        const supabaseClient = store.getSupabaseClient();
        const { data: { user: currentUser } } = await supabaseClient?.auth.getUser() || { data: { user: null } };

        // 저장소의 사용자가 바뀌었으면 이전 사용자의 가짜 프로필을 쓰지 않는다.
        if (currentUser && currentUser.id === userId && isCurrentUser(store, userId) && !sessionChanged()) {
          const fallbackProfile: UserProfiles = {
            id: userId,
            email: currentUser.email || null,
            nickname: currentUser.user_metadata?.name ||
                     currentUser.user_metadata?.full_name ||
                     currentUser.email?.split('@')[0] ||
                     'User',
            avatar_url: null,
            country_code: null,
            is_admin: true,
            is_super_admin: false,
            star_candy: 0,
            star_candy_bonus: 0,
            cotton_candy: 0,
            jma_candy: 0,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            last_ip: null,
            language: null,
            birth_date: null,
            birth_time: null,
            deleted_at: null,
            gender: null,
            open_ages: false,
            open_gender: false
          };

          debugLog('🐛 [AuthStore] 개발환경 fallback 프로필 생성:', {
            nickname: fallbackProfile.nickname,
            is_admin: fallbackProfile.is_admin
          });

          store.updateState({
            ...store.getState(),
            userProfile: fallbackProfile,
          });

          return fallbackProfile;
        }
      }

      return null;
    }
  })()
    .finally(() => {
      // 세대가 바뀌었으면 그때 기록은 이미 지워졌다. 지금 기록은 뒤의 로드가 남긴 것이라 둔다.
      if (!confirmed && !sessionChanged()) clearProfileConfirmation(userId);
      if (profileLoadPromises.get(userId) === loadPromise) profileLoadPromises.delete(userId);
    });

  profileLoadEpochs.set(loadPromise, sessionEpoch);
  profileLoadPromises.set(userId, loadPromise);
  return loadPromise;
}
