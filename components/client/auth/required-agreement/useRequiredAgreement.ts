'use client';

/**
 * 필수 약관 동의 화면의 상태 기계 (PICNIC-3353).
 *
 * - 요청은 화면이 확인한 신원(사용자 + session_id)의 토큰으로만 보낸다.
 * - 계정이 바뀌면 입력을 버리고 현재 계정의 상태를 다시 읽는다. 이전 계정의 늦은 응답은 버린다.
 * - 제출은 한 번에 하나다. 저장과 독립 재조회가 확인되면 미들웨어를 다시 타도록 하드 이동한다.
 * - 동의 뒤 투표·결제 같은 요청을 대신 다시 보내지 않는다. 사용자가 직접 다시 실행한다.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { browserAgreementTransport } from '@/lib/required-agreement/browser-transport';
import {
  clearSessionIfCurrent,
  readBrowserIdentity,
  type BrowserAgreementIdentity,
} from '@/lib/required-agreement/browser-identity';
import {
  createRequiredAgreementClient,
  requiredAgreementErrorKind,
  type RequiredAgreementErrorKind,
} from '@/lib/required-agreement/client';
import {
  isAgreementComplete,
  safeReturnPath,
  SELF_DELETE_API_PATH,
  SELF_DELETE_CONFIRMATION,
} from '@/lib/required-agreement/contract';

export type AgreementScreenPhase = 'checking' | 'signed-out' | 'required' | 'agreed' | 'inactive' | 'unavailable';

/** required 화면에 함께 보여 줄 안내. */
export type AgreementNotice = 'SESSION_CHANGED' | 'INVALID' | null;

/** unavailable 화면의 문구. outcome-unknown 은 제출이 저장됐는지 모르는 경우다. */
export type UnavailableCause = 'unavailable' | 'outcome-unknown';

type BusyKind = 'submit' | 'withdraw';
type BusyLock = { kind: BusyKind; token: number };

interface Options {
  lang: string;
  returnTo: string | null;
  reason: string | null;
}

interface RefreshOptions {
  /** 계정 변경을 이미 한 번 처리한 뒤의 재확인이면 true. 같은 오류가 다시 나면 반복하지 않는다. */
  afterSessionChange?: boolean;
}

const OUTCOME_UNKNOWN_KINDS = new Set<RequiredAgreementErrorKind>(['OUTCOME_UNKNOWN', 'MISMATCH', 'CONTRACT']);

/**
 * 본인 탈퇴 응답의 처리 방향.
 * reauth: 세션이 거절됐다. 삭제는 됐는데 응답만 잃었을 수 있어 신원을 다시 읽는다.
 * unknown: 삭제 여부를 모른다. 새로 고침하면 미들웨어가 실제 상태를 정한다.
 */
type WithdrawOutcome = 'deleted' | 'reauth' | 'session-changed' | 'unknown' | 'failed';

function withdrawOutcome(status: number, payload: unknown): WithdrawOutcome {
  // JSON 이 아닌 본문은 프록시 오류 등이다. 삭제가 됐는지 모른다.
  if (typeof payload !== 'object' || payload === null) return 'unknown';
  const { success, code } = payload as { success?: unknown; code?: unknown };
  if (status === 200 && success === true) return 'deleted';
  if ((status === 401 && code === 'UNAUTHORIZED') || (status === 403 && code === 'SELF_DELETE_REJECTED')) {
    return 'reauth';
  }
  if ((status === 409 && code === 'SESSION_CHANGED') || (status === 403 && code === 'SELF_ONLY')) {
    return 'session-changed';
  }
  if ((status === 502 && code === 'SELF_DELETE_FAILED') || status === 503) return 'unknown';
  return 'failed';
}

export function useRequiredAgreement({ lang, returnTo, reason }: Options) {
  const client = useMemo(() => createRequiredAgreementClient(browserAgreementTransport), []);
  const target = safeReturnPath(returnTo, lang);
  const loginPath = `/${lang}/login`;

  const [phase, setPhase] = useState<AgreementScreenPhase>('checking');
  const [identity, setIdentity] = useState<BrowserAgreementIdentity | null>(null);
  const [termsChecked, setTermsChecked] = useState(false);
  const [privacyChecked, setPrivacyChecked] = useState(false);
  const [notice, setNotice] = useState<AgreementNotice>(null);
  const [cause, setCause] = useState<UnavailableCause>('unavailable');
  const [busy, setBusy] = useState<BusyKind | null>(null);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [withdrawAck, setWithdrawAck] = useState(false);
  const [withdrawFailed, setWithdrawFailed] = useState(false);
  // 실패 문구와 함께 새로 고침 버튼을 보여 줄지. 삭제 여부를 모를 때만 true.
  const [withdrawReloadable, setWithdrawReloadable] = useState(false);

  // 비동기 결과가 도착했을 때 대조하는 기준. 렌더를 기다리지 않도록 ref 로 둔다.
  const identityRef = useRef<BrowserAgreementIdentity | null>(null);
  const mountedRef = useRef(false);
  // 상태 조회 세대. 새 조회가 시작되면 이전 조회의 응답은 버린다.
  const readSeqRef = useRef(0);
  const busyRef = useRef<BusyLock | null>(null);
  const lockSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const acquire = useCallback((kind: BusyKind): BusyLock | null => {
    if (busyRef.current) return null;
    const lock = { kind, token: ++lockSeqRef.current };
    busyRef.current = lock;
    setBusy(kind);
    return lock;
  }, []);

  const release = useCallback((lock: BusyLock) => {
    if (busyRef.current?.token !== lock.token) return;
    busyRef.current = null;
    if (mountedRef.current) setBusy(null);
  }, []);

  const goSignedOut = useCallback(() => {
    readSeqRef.current += 1;
    setPhase('signed-out');
    window.location.replace(loginPath);
  }, [loginPath]);

  const goToReturn = useCallback(() => {
    window.location.replace(target);
  }, [target]);

  /** 새 신원을 화면의 신원으로 삼는다. key 가 바뀌면 이전 계정의 입력을 모두 버린다. */
  const adopt = useCallback((next: BrowserAgreementIdentity) => {
    const previous = identityRef.current;
    identityRef.current = next;
    if (previous?.key === next.key) return false;
    setIdentity(next);
    setTermsChecked(false);
    setPrivacyChecked(false);
    setNotice(null);
    setWithdrawOpen(false);
    setWithdrawAck(false);
    setWithdrawFailed(false);
    setWithdrawReloadable(false);
    return previous !== null;
  }, []);

  const showUnavailable = useCallback((nextCause: UnavailableCause) => {
    setCause(nextCause);
    setPhase('unavailable');
  }, []);

  // refresh 와 loadStatus 는 서로를 부른다(계정 변경 뒤 재확인). ref 로 순환을 끊는다.
  const refreshRef = useRef<(options?: RefreshOptions) => Promise<void>>(async () => {});

  const loadStatus = useCallback(
    async (subject: BrowserAgreementIdentity, options: RefreshOptions = {}) => {
      const seq = ++readSeqRef.current;
      const isCurrent = () =>
        mountedRef.current && readSeqRef.current === seq && identityRef.current?.key === subject.key;
      setPhase('checking');
      try {
        const state = await client.readStatus(subject);
        if (!isCurrent()) return;
        if (!isAgreementComplete(state, subject.userId)) {
          setPhase('required');
          return;
        }
        setPhase('agreed');
        // D4: reason 이 있으면 미들웨어가 실패하는 중일 수 있다. 자동 왕복을 막고 버튼으로 돌아가게 한다.
        if (!reason) goToReturn();
      } catch (error) {
        if (!isCurrent()) return;
        const kind = requiredAgreementErrorKind(error);
        if (kind === 'SESSION') {
          goSignedOut();
        } else if (kind === 'FORBIDDEN') {
          setPhase('inactive');
        } else if (kind === 'SESSION_CHANGED' && !options.afterSessionChange) {
          setNotice('SESSION_CHANGED');
          void refreshRef.current({ afterSessionChange: true });
        } else {
          showUnavailable('unavailable');
        }
      }
    },
    [client, goSignedOut, goToReturn, reason, showUnavailable],
  );

  /** 저장된 세션을 다시 읽고 그 신원의 상태를 읽는다. */
  const refresh = useCallback(
    async (options: RefreshOptions = {}) => {
      const seq = ++readSeqRef.current;
      setPhase('checking');
      let next: BrowserAgreementIdentity | null;
      try {
        next = await readBrowserIdentity();
      } catch {
        if (mountedRef.current && readSeqRef.current === seq) showUnavailable('unavailable');
        return;
      }
      if (!mountedRef.current || readSeqRef.current !== seq) return;
      if (!next) {
        goSignedOut();
        return;
      }
      if (adopt(next) || options.afterSessionChange) setNotice('SESSION_CHANGED');
      await loadStatus(next, options);
    },
    [adopt, goSignedOut, loadStatus, showUnavailable],
  );
  refreshRef.current = refresh;

  // 첫 확인.
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 다른 탭에서 로그아웃하거나 계정을 바꾸고 돌아온 경우를 잡는다.
  useEffect(() => {
    const recheck = async () => {
      const current = identityRef.current;
      // 첫 확인이 아직 신원을 정하지 않았다. 첫 확인이 처리한다.
      if (!current) return;
      let next: BrowserAgreementIdentity | null;
      try {
        next = await readBrowserIdentity();
      } catch {
        // 일시 장애로 로그아웃을 단정하지 않는다. 다음 제출 직전에 다시 읽는다.
        return;
      }
      if (!mountedRef.current || identityRef.current?.key !== current.key) return;
      if (!next) {
        goSignedOut();
        return;
      }
      if (next.key === current.key) {
        // 같은 세션의 토큰 갱신. 상태를 다시 읽지 않는다.
        identityRef.current = next;
        return;
      }
      adopt(next);
      setNotice('SESSION_CHANGED');
      await loadStatus(next);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void recheck();
    };
    const onFocus = () => void recheck();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void recheck();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [adopt, goSignedOut, loadStatus]);

  /**
   * 동작 직전에 저장된 세션을 다시 읽는다. 화면의 신원과 같으면 최신 토큰을 돌려준다.
   * 로그아웃됐거나 계정이 바뀌었으면 그 처리를 하고 null 을 돌려준다(요청을 보내지 않는다).
   */
  const confirmIdentity = useCallback(
    async (expected: BrowserAgreementIdentity): Promise<BrowserAgreementIdentity | 'unavailable' | null> => {
      let fresh: BrowserAgreementIdentity | null;
      try {
        fresh = await readBrowserIdentity();
      } catch {
        return 'unavailable';
      }
      if (!mountedRef.current || identityRef.current?.key !== expected.key) return null;
      if (!fresh) {
        goSignedOut();
        return null;
      }
      if (fresh.key !== expected.key) {
        adopt(fresh);
        setNotice('SESSION_CHANGED');
        void loadStatus(fresh);
        return null;
      }
      identityRef.current = fresh;
      return fresh;
    },
    [adopt, goSignedOut, loadStatus],
  );

  const submit = useCallback(async () => {
    // 사용자가 본 신원에 묶는다. 재확인이 렌더 전에 ref 를 다른 계정으로 바꿨으면 보내지 않는다.
    const current = identity;
    if (!current || identityRef.current?.key !== current.key || phase !== 'required') return;
    if (!termsChecked || !privacyChecked) {
      setNotice('INVALID');
      return;
    }
    const lock = acquire('submit');
    if (!lock) return;
    setNotice(null);
    const key = current.key;
    const choice = { termsAccepted: termsChecked, privacyAccepted: privacyChecked };
    const fresh = await confirmIdentity(current);
    if (fresh === null) {
      release(lock);
      return;
    }
    if (fresh === 'unavailable') {
      // 아무것도 보내지 않았다. 상태를 다시 읽게 한다.
      release(lock);
      showUnavailable('unavailable');
      return;
    }
    const isCurrent = () => mountedRef.current && identityRef.current?.key === key;
    try {
      await client.submit(fresh, choice, { isCurrent });
      if (!isCurrent()) {
        release(lock);
        return;
      }
      // 이동하는 동안 다른 동작을 막도록 잠금을 유지한다.
      goToReturn();
    } catch (error) {
      release(lock);
      if (!mountedRef.current) return;
      const kind = requiredAgreementErrorKind(error);
      // 응답을 기다리는 동안 계정이 바뀌었다. 바뀐 계정의 확인이 화면을 맡는다.
      if (identityRef.current?.key !== key) return;
      if (kind === 'SESSION') goSignedOut();
      else if (kind === 'FORBIDDEN') setPhase('inactive');
      else if (kind === 'INVALID') setNotice('INVALID');
      else if (kind === 'SESSION_CHANGED') void refresh({ afterSessionChange: true });
      else showUnavailable(OUTCOME_UNKNOWN_KINDS.has(kind) ? 'outcome-unknown' : 'unavailable');
    }
  }, [
    acquire,
    client,
    confirmIdentity,
    goSignedOut,
    goToReturn,
    identity,
    phase,
    privacyChecked,
    refresh,
    release,
    showUnavailable,
    termsChecked,
  ]);

  const retry = useCallback(() => {
    if (busyRef.current) return;
    setNotice(null);
    void refresh();
  }, [refresh]);

  const openWithdraw = useCallback(() => {
    if (busyRef.current) return;
    setWithdrawOpen(true);
    setWithdrawAck(false);
    setWithdrawFailed(false);
    setWithdrawReloadable(false);
  }, []);

  const cancelWithdraw = useCallback(() => {
    if (busyRef.current) return;
    setWithdrawOpen(false);
    setWithdrawAck(false);
    setWithdrawFailed(false);
    setWithdrawReloadable(false);
  }, []);

  const reloadPage = useCallback(() => {
    window.location.reload();
  }, []);

  const confirmWithdraw = useCallback(async () => {
    // 확인 체크를 한 그 계정만 탈퇴한다. ref 가 다른 계정으로 바뀌었으면 요청하지 않는다.
    const current = identity;
    if (!current || identityRef.current?.key !== current.key || !withdrawAck) return;
    const lock = acquire('withdraw');
    if (!lock) return;
    setWithdrawFailed(false);
    setWithdrawReloadable(false);
    const key = current.key;
    const fresh = await confirmIdentity(current);
    if (fresh === null) {
      release(lock);
      return;
    }
    if (fresh === 'unavailable' || !fresh.sessionId) {
      // 탈퇴를 요청하지 않았다. 세션 정보가 없으면 서버가 본인 세션을 대조할 수 없다.
      release(lock);
      setWithdrawFailed(true);
      return;
    }
    let outcome: WithdrawOutcome;
    try {
      const response = await fetch(SELF_DELETE_API_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: fresh.userId, sessionId: fresh.sessionId, confirmation: SELF_DELETE_CONFIRMATION }),
      });
      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      outcome = withdrawOutcome(response.status, payload);
    } catch {
      // 요청이 서버에 닿았는지 모른다.
      outcome = 'unknown';
    }
    if (outcome === 'deleted') {
      // 계정은 이미 삭제됐다. 이 브라우저의 세션이 아직 그 세션일 때만 지운다(대조와 삭제를 한 동기 단계에서).
      if (clearSessionIfCurrent(key) !== 'other') {
        window.location.replace(loginPath);
        return;
      }
      // 그 사이 다른 계정(또는 다른 세션)으로 로그인했다. 로그인으로 보내지 않고 그 신원의 상태를 보여 준다.
      release(lock);
      if (!mountedRef.current || identityRef.current?.key !== key) return;
      setWithdrawOpen(false);
      setWithdrawAck(false);
      void refresh({ afterSessionChange: true });
      return;
    }
    release(lock);
    if (!mountedRef.current || identityRef.current?.key !== key) return;
    if (outcome === 'reauth') {
      // 세션이 남아 있으면 실패 문구를 두고, 없으면 refresh 가 로그인으로 보낸다.
      setWithdrawFailed(true);
      void refresh();
    } else if (outcome === 'session-changed') {
      // 서버가 본 세션이 화면의 세션과 다르다. 확인을 다시 받도록 패널을 닫는다.
      setWithdrawOpen(false);
      setWithdrawAck(false);
      void refresh({ afterSessionChange: true });
    } else {
      setWithdrawFailed(true);
      setWithdrawReloadable(outcome === 'unknown');
    }
  }, [acquire, confirmIdentity, identity, loginPath, refresh, release, withdrawAck]);

  return {
    phase,
    identity,
    reason,
    cause,
    notice,
    termsChecked,
    privacyChecked,
    setTermsChecked,
    setPrivacyChecked,
    submitting: busy === 'submit',
    withdrawing: busy === 'withdraw',
    busy: busy !== null,
    submit,
    retry,
    continueToReturn: goToReturn,
    withdrawOpen,
    withdrawAck,
    withdrawFailed,
    withdrawReloadable,
    reloadPage,
    setWithdrawAck,
    openWithdraw,
    cancelWithdraw,
    confirmWithdraw,
  };
}
