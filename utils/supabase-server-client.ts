import { createServerClient } from "@supabase/ssr";
import { cache } from "react";
import type { CookieOptions } from "@supabase/ssr";
import { nextSessionCookies } from "@/lib/supabase/next-session-cookies";

/**
 * 서버 환경 체크 - 엄격한 검증
 */
function assertServerEnvironment() {
  if (typeof window !== "undefined") {
    throw new Error(
      "createClient는 서버 환경에서만 호출해야 합니다. 클라이언트에서는 createClientComponentClient를 사용하세요.",
    );
  }
  
  if (typeof process === "undefined") {
    throw new Error("서버 환경이 아닙니다. process 객체를 찾을 수 없습니다.");
  }
}

/**
 * 로그인 쿠키. 다른 서버 코드와 같은 사본을 읽고 같은 규칙으로 쓴다(lib/supabase/next-session-cookies.ts).
 * Request scope 밖이면 쿠키 없이 동작한다.
 */
async function createSafeCookies() {
  try {
    const { cookies, headers } = await import("next/headers");
    return nextSessionCookies(await cookies(), await headers());
  } catch (error) {
    return { getAll: () => [], setAll: () => {} };
  }
}

/**
 * 서버 컴포넌트에서만 사용할 수 있는 Supabase 클라이언트 생성
 * Next.js 15 App Router 환경에서 안전하게 cookies 사용
 */
export const createClient = cache(async () => {
  assertServerEnvironment();

  return createServerClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_ANON_KEY!,
    { cookies: await createSafeCookies() },
  );
});

export default createClient;

/**
 * 서버 액션에서 사용할 수 있는 Supabase 클라이언트
 */
export async function createServerActionClient() {
  assertServerEnvironment();
  
  try {
    const { cookies } = await import("next/headers");
    const cookieStore = await cookies();

    return createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          get(name: string) {
            return cookieStore.get(name)?.value;
          },
          set(name: string, value: string, options: CookieOptions) {
            cookieStore.set(name, value, options);
          },
          remove(name: string, options: CookieOptions) {
            cookieStore.delete(name);
          },
        },
      },
    );
  } catch (error) {
    if (process.env.NODE_ENV === 'development') {
      console.warn("서버 액션에서 next/headers 사용 불가능:", error);
    }
    
    return createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          get: () => undefined,
          set: () => {},
          remove: () => {},
        },
      },
    );
  }
}

// 호환성을 위한 deprecated 별칭
export const createServerComponentClient = createClient; 