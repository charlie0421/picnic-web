'use client';

import { replaySignals } from '@/lib/sentry/replay/signals';

import { usePathname, useRouter } from 'next/navigation';
import { useLanguageStore } from '../stores/languageStore';
import { SUPPORTED_LANGUAGES, DEFAULT_LANGUAGE, type Language } from '../config/settings';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import { hasLoadedMemberProfile } from '@/lib/required-agreement/handle-required-agreement';
import { createMemberRequestDeadline, openMemberRequest, type MemberRequest } from '@/lib/supabase/member-request';

interface LocaleRouterReturn {
  currentLocale: Language;
  supportedLocales: readonly Language[];
  defaultLocale: Language;
  push: (href: string, locale?: Language) => void;
  replace: (href: string, locale?: Language) => void;
  refresh: () => void;
  changeLocale: (locale: Language, preservePath?: boolean) => void;
  getLocalizedPath: (path: string, locale?: Language) => string;
  isValidLocale: (locale: string) => locale is Language;
  removeLocaleFromPath: (path: string) => string;
  extractLocaleFromPath: (path: string) => { locale: Language; path: string };
  loadTranslations: (locale: Language) => Promise<boolean>;
  t: (key: string, args?: Record<string, string>) => string;
}

/**
 * Hook for locale-based routing with local translations
 * 로케일 기반 라우팅과 로컬 번역 시스템을 위한 Hook
 */
export function useLocaleRouter(): LocaleRouterReturn {
  const router = useRouter();
  const pathname = usePathname();
  const { currentLanguage, setLanguage, translations, loadTranslations: storeLoadTranslations, t: storeT } = useLanguageStore();

  // 로케일 유효성 검사
  const isValidLocale = (locale: string): locale is Language => {
    return SUPPORTED_LANGUAGES.includes(locale as Language);
  };

  // 경로와 쿼리·해시를 나눈다. 언어 판정은 경로로만 한다('/ko?next=x' 의 첫 세그먼트는 'ko' 다).
  const splitPathSuffix = (value: string): [string, string] => {
    const index = value.search(/[?#]/);
    return index === -1 ? [value, ''] : [value.slice(0, index), value.slice(index)];
  };

  // 현재 경로에서 로케일 추출
  const extractLocaleFromPath = (path: string): { locale: Language; path: string } => {
    const [pathOnly, suffix] = splitPathSuffix(path);
    const segments = pathOnly.split('/').filter(Boolean);
    let firstSegment = segments[0];
    // 레거시 호환: '/zh' → 'zh-cn'
    if (firstSegment === 'zh') firstSegment = 'zh-cn';

    if (firstSegment && isValidLocale(firstSegment)) {
      return {
        locale: firstSegment as Language,
        path: '/' + segments.slice(1).join('/') + suffix
      };
    }
    
    return {
      locale: DEFAULT_LANGUAGE,
      path: path
    };
  };

  // 현재 로케일 감지
  const { locale: currentLocale } = extractLocaleFromPath(pathname);

  // 경로에서 로케일 제거
  const removeLocaleFromPath = (path: string): string => {
    const { path: cleanPath } = extractLocaleFromPath(path);
    return cleanPath || '/';
  };

  // 로케일화된 경로 생성
  const getLocalizedPath = (path: string, locale?: Language): string => {
    const targetLocale = locale || currentLocale;
    const [cleanPath, suffix] = splitPathSuffix(removeLocaleFromPath(path));

    // 🔧 모든 언어에 대해 일관된 prefix 적용 (영어 포함)
    // DEFAULT_LANGUAGE 특별 처리 제거: app/[lang] 구조에서는 모든 언어가 prefix 필요
    return `/${targetLocale}${cleanPath === '/' ? '' : cleanPath}${suffix}`;
  };

  // 네비게이션 함수들
  const push = (href: string, locale?: Language) => {
    const localizedHref = getLocalizedPath(href, locale);
    replaySignals.close();
    router.push(localizedHref);
  };

  const replace = (href: string, locale?: Language) => {
    const localizedHref = getLocalizedPath(href, locale);
    replaySignals.close();
    router.replace(localizedHref);
  };

  const refresh = () => {
    replaySignals.close();
    router.refresh();
  };

  // 로케일 변경
  const changeLocale = async (locale: Language, preservePath = true) => {
    if (!isValidLocale(locale) || locale === currentLocale) {
      return;
    }

    replaySignals.close();
    // 언어 스토어 업데이트
    setLanguage(locale);

    // 쿠키에 언어 설정 저장
    if (typeof document !== 'undefined') {
      document.cookie = `locale=${locale}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
    }

    // user_profiles.language 업데이트 (로그인한 사용자인 경우에만)
    // 확인 기록을 잃어 쓰기를 멈췄거나 건너뛰었으면 실패가 아니다.
    let member: MemberRequest | null = null;
    // 세션 읽기나 SDK 의 토큰 await 가 끝나지 않아도 언어 변경마다 감시가 쌓이지 않게 상한을 둔다.
    const deadline = createMemberRequestDeadline();
    try {
      const supabase = createBrowserSupabaseClient();
      const { data: { user } } = await supabase.auth.getUser();

      // 필수 약관 동의 전에는 프로필에 쓰지 않는다(PICNIC-3353, D12). 프로필이 로드됐으면 동의한 회원이다.
      if (user && await hasLoadedMemberProfile(user.id)) {
        // 언어 코드 정규화 (zh-cn -> zh, zh-tw -> zh-TW 등)
        let normalizedLanguage: string = locale;
        if (locale === 'zh-cn') {
          normalizedLanguage = 'zh';
        } else if (locale === 'zh-tw') {
          normalizedLanguage = 'zh-TW';
        }
        
        // 확인한 회원의 세션 토큰으로만 쓴다. 기록을 잃으면 곧바로 중단한다. 쿠키·번역·이동은 그대로 한다.
        member = await openMemberRequest(supabase, user.id, { outer: deadline.signal });
        if (member) {
          // SDK 가 세션을 기다리는 동안에도 상한이나 기록 손실로 신호가 중단되면 바로 이어 간다.
          // 중단은 아래 catch 에서 경고 없이 넘긴다.
          const { error } = await member.race<{ error: unknown }>(
            (supabase as any)
              .from('user_profiles')
              .update({ language: normalizedLanguage })
              .eq('id', user.id)
              .abortSignal(member.signal)
              .setHeader('Authorization', member.authorization),
          );

          if (!member.signal.aborted) {
            if (error) {
              console.warn('Failed to update user_profiles.language:', error);
            } else {
              console.log('Updated user_profiles.language to:', normalizedLanguage);
            }
          }
        }
      }
    } catch (error) {
      // 로그인하지 않은 경우나 업데이트 실패는 무시 (앱 동작에는 영향 없음)
      if (!member?.signal.aborted) console.warn('Failed to update user_profiles.language:', error);
    } finally {
      member?.close();
      deadline.clear();
    }

    // 로컬 번역 로드
    await loadTranslations(locale);

    // 경로 변경
    if (preservePath) {
      // 경로와 쿼리를 이동 직전에 같은 곳(window.location)에서 함께 읽는다. 위의 await 사이에 사용자가 다른
      // 페이지로 이동했을 수 있어, 렌더 시점의 pathname 에 새 쿼리를 붙이면 서로 다른 페이지의 값이 섞인다.
      // useSearchParams() 는 쓰지 않는다 — 정적 프리렌더에서 Suspense 경계를 요구하는데 이 훅은
      // 레이아웃(Header·Footer)에서 쓰여 경계를 둘 수 없다.
      const location = typeof window !== 'undefined' ? window.location : null;
      const currentPath = removeLocaleFromPath(location?.pathname ?? pathname);
      const newPath = getLocalizedPath(currentPath, locale);
      const query = location?.search.replace(/^\?/, '') ?? '';
      router.push(query ? `${newPath}?${query}` : newPath);
    } else {
      const newPath = getLocalizedPath('/', locale);
      router.push(newPath);
    }
  };

  // 로컬 번역 로드
  const loadTranslations = async (locale: Language): Promise<boolean> => {
    try {
      // 기존 스토어의 loadTranslations 함수 사용 (로컬 JSON에서 로드)
      await storeLoadTranslations(locale);
      return true;
    } catch (error) {
      console.error(`Failed to load translations for ${locale}:`, error);
      return false;
    }
  };

  // 번역 함수 (스토어의 t 함수 사용)
  const t = (key: string, args?: Record<string, string>): string => {
    return storeT(key, args);
  };

  return {
    currentLocale,
    supportedLocales: SUPPORTED_LANGUAGES,
    defaultLocale: DEFAULT_LANGUAGE,
    push,
    replace,
    refresh,
    changeLocale,
    getLocalizedPath,
    isValidLocale,
    removeLocaleFromPath,
    extractLocaleFromPath,
    loadTranslations,
    t,
  };
} 