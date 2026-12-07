'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import styles from './PortOneHostedCheckout.module.css';
import { useSWRConfig } from 'swr';
import { Dialog } from '@/components/ui/Dialog';
import { WALLET_SUMMARY_KEY } from '@/hooks/useWalletSummary';
import { portOneService } from '@/lib/payment/portone';
import { WEB_CARD_REFUND_POLICY, WEB_CARD_REFUND_SECTION } from '@/lib/payment/web-card-refund-policy';
import { buildHostedPaymentRequest, confirmHosted, HostedQuoteRefused, HostedUnavailable, lookupHosted, readHostedCheckout,
  readHostedCheckoutForOrder, readHostedQuote, readHostedResponse, readHostedStatus, restoreHostedAttempt, saveHostedAttempt,
  type HostedAttempt, type HostedCheckout, type HostedQuote, type HostedState } from '@/lib/payment/portone-hosted-browser';
import { RequiredAgreementRedirect } from '@/lib/required-agreement/handle-required-agreement';

type Props = { userId: string; productId: string | null; resumeOrderId: string | null; canLaunch: boolean; language: string;
  t: (key: string) => string; onClose: () => void; productName?: (productId: string) => string | null;
  productPreview?: { name: string; amount: number } | null };

const STATUS_INTERVAL_MS = 5_000;
const STATUS_FAST_WINDOW_MS = 120_000;
const STATUS_SLOW_INTERVAL_MS = 30_000;
const PRIMARY_BUTTON = `w-full rounded-xl px-4 py-3 text-sm font-semibold text-white focus-visible:ring-2 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${styles.primaryAction}`;

function waitingForStatus(state: HostedState | null) {
  return state === 'PENDING' || state === 'AWAITING_DEPOSIT' || state === 'REFUND_PENDING';
}

const LABELS: Partial<Record<HostedState, [string, string]>> = {
  AWAITING_DEPOSIT: ['가상계좌 입금을 기다리고 있습니다. 입금이 확인되면 별사탕이 지급됩니다.',
    'Waiting for your bank deposit. Star candy is added after the deposit is confirmed.'],
  CANCELLED: ['결제가 취소되었습니다. 별사탕은 지급되지 않았습니다. 새로 구매할 수 있습니다.',
    'The payment was cancelled. No star candy was added. You can make a new purchase.'],
  REFUND_PENDING: ['환불을 처리하고 있습니다.', 'Your refund is being processed.'],
  REFUNDED: ['환불이 완료되었습니다. 새로 구매할 수 있습니다.', 'Your refund is complete. You can make a new purchase.'],
  FAILED: ['결제가 완료되지 않았습니다. 새로 구매할 수 있습니다.', 'The payment did not complete. You can make a new purchase.'],
  // Neutral on purpose: a review and another account's order look the same, so nothing about the order is disclosed.
  BLOCKED: ['이 주문은 이 계정에서 이어갈 수 없거나 확인이 필요합니다. 주문한 계정으로 로그인했는지 확인하고, 계속되면 고객센터에 문의해 주세요.',
    'This order cannot continue in this account or needs a manual check. Check that you signed in with the ordering account, '
      + 'and contact support if this continues.'],
  EXPIRED: ['주문 유효 시간이 지나 결제가 진행되지 않았습니다. 새로 구매해 주세요.',
    'This order expired before payment, so it was not charged. Please make a new purchase.'],
};
function statusLabel(state: HostedState, ko: boolean): string | null {
  const pair = LABELS[state];
  return pair ? pair[ko ? 0 : 1] : null;
}

// Device-dependent request fields only (for example the KG mobile gift certificate kind). The SDK picks the window.
function mobileBrowser() {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/**
 * One PortOne choice: the merchant PG window shows the methods its channel offers. PICNIC adds no method picker.
 * The server binds order, environment, channel and price.
 */
export function PortOneHostedCheckout({ userId, productId, resumeOrderId, canLaunch, language, t, onClose, productName, productPreview }: Props) {
  const { mutate } = useSWRConfig();
  const storageKey = 'picnic.portone-hosted.v1:' + userId;
  const policy = process.env.NEXT_PUBLIC_WEB_PORTONE_POLICY_VERSION;
  const ko = language === 'ko';
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const focusedControl = useRef<HTMLElement | null>(null);
  const [restored] = useState(() => {
    try { return { attempt: restoreHostedAttempt(sessionStorage, storageKey), failed: false }; }
    // A return is resumed from the server by order id, so unreadable tab storage is not an error there.
    catch { return { attempt: null, failed: !resumeOrderId }; }
  });
  const [attempt, setAttempt] = useState<HostedAttempt | null>(restored.attempt);
  const [consent, setConsent] = useState(false);
  const [consentOpen, setConsentOpen] = useState(!restored.attempt?.launched);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(restored.failed);
  const [unavailable, setUnavailable] = useState(false);
  const [outcome, setOutcome] = useState<HostedState | null>(null);
  const [buyerNeeded, setBuyerNeeded] = useState(false);
  const [buyer, setBuyer] = useState({ fullName: '', email: '', phoneNumber: '' });
  const inFlight = useRef(false);
  const actionRevision = useRef(0);
  const mounted = useRef(false);
  // On a return the owned order decides. A saved attempt counts only when it is that same order; an unrelated saved
  // attempt is never shown, used, launched or erased here.
  const related = !resumeOrderId || attempt?.quote?.orderId === resumeOrderId;
  const sameProduct = !productId || !attempt || attempt.input.productId === productId.toUpperCase();
  // A launched order stays available for status checks even when a different product is selected.
  const quote = related && (sameProduct || attempt?.launched) ? attempt?.quote : undefined;
  const orderId = resumeOrderId ?? quote?.orderId ?? null;
  const granted = outcome === 'GRANTED';
  const checkingCredit = confirming || outcome === 'PENDING';
  const checkingLabel = ko ? '충전 확인 중' : t('label_payment_pending');
  const waiting = waitingForStatus(outcome);
  // Launch only while nothing is recorded for this order. Any recorded outcome is reported, never relaunched.
  const canPay = Boolean(canLaunch && quote && productId && sameProduct
    && (outcome === 'NOT_SUBMITTED' || (!attempt?.launched && (outcome === null || outcome === 'UNAVAILABLE')))
    && Date.parse(quote.expiresAt) > Date.now() && attempt?.input.acceptedPolicyVersion === policy);
  // On a return, with or without a saved quote, an owned positive NOT_SUBMITTED allows one explicit same-order reopen.
  // It always comes from the canonical server checkout. Never a new order, a saved price or a stored token.
  const canReopen = Boolean(canLaunch && resumeOrderId && outcome === 'NOT_SUBMITTED');
  const canStart = canLaunch && !quote && !resumeOrderId && productId && !granted && outcome !== 'REFUNDED';
  const showConsent = Boolean(consentOpen && canStart && productPreview);
  const revealCheckout = !showConsent && (!busy || checkingCredit);
  const summary = quote ? (sameProduct ? quote : null) : canStart ? productPreview : null;
  const status = granted ? t('payment_success') : checkingCredit ? checkingLabel
    : (outcome && statusLabel(outcome, ko)) || (busy ? t('processing') : null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!showConsent) heading.current?.focus({ preventScroll: true });
  }, [showConsent]);

  useEffect(() => {
    if (revealCheckout) heading.current?.scrollIntoView?.({ block: 'nearest' });
  }, [revealCheckout]);

  useEffect(() => {
    // Keep keyboard focus in the checkout when the current step removes its focused control.
    // Leave focus alone when the customer or the PG window has already moved it elsewhere.
    if (focusedControl.current && !focusedControl.current.isConnected) {
      focusedControl.current = null;
      if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
    }
  });

  function save(next: HostedAttempt) { saveHostedAttempt(sessionStorage, storageKey, next); setAttempt(next); }
  // Clears only this order's saved attempt. Storage failures are ignored: the server status stays authoritative.
  const clear = useCallback(() => {
    if (related) {
      try { sessionStorage.removeItem(storageKey); } catch { /* Unavailable storage holds nothing to clear. */ }
      setAttempt(null);
    }
    setConsent(false);
  }, [related, storageKey]);

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    actionRevision.current += 1;
    inFlight.current = true; setBusy(true); setFailed(false); setUnavailable(false);
    setConsentOpen(false);
    try { await action(); }
    catch (error) {
      // 필수 약관 동의 전(PICNIC-3353): 동의 화면으로 이동 중이다. 실패 문구를 띄우지 않는다.
      if (error instanceof RequiredAgreementRedirect) return;
      if (mounted.current) { if (error instanceof HostedUnavailable) setUnavailable(true); else setFailed(true); }
    }
    finally {
      inFlight.current = false;
      if (mounted.current) { setBusy(false); setConfirming(false); }
    }
  }

  const settle = useCallback((state: HostedState) => {
    if (!mounted.current) return;
    setOutcome(state);
    // An ended attempt is done; the customer can start a new purchase. Deposit waits and refunds keep the order to recheck.
    if (state === 'GRANTED' || state === 'CANCELLED' || state === 'REFUNDED' || state === 'FAILED' || state === 'EXPIRED') clear();
    if (state === 'GRANTED' || state === 'REFUNDED') void mutate(WALLET_SUMMARY_KEY).catch(() => undefined);
  }, [clear, mutate]);

  useEffect(() => {
    if (!orderId || !waiting) return;

    const pendingOrderId = orderId;
    const fastUntil = Date.now() + STATUS_FAST_WINDOW_MS;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;

    function schedule() {
      const delay = Date.now() < fastUntil ? STATUS_INTERVAL_MS : STATUS_SLOW_INTERVAL_MS;
      if (active) timer = setTimeout(checkStatus, delay);
    }

    async function checkStatus() {
      if (!active) return;

      if (!inFlight.current) {
        const revision = actionRevision.current;
        try {
          // The GET reads the stored order. It does not run provider recovery or submit a payment.
          const state = await readHostedStatus(pendingOrderId);
          if (!active) return;
          if (revision === actionRevision.current && state !== 'UNAVAILABLE' && state !== 'NOT_SUBMITTED') {
            setFailed(false);
            setUnavailable(false);
            settle(state);
            if (!waitingForStatus(state)) return;
          }
        } catch { /* Keep the last known status during a transient read failure. */ }
      }
      schedule();
    }

    schedule();
    return () => { active = false; clearTimeout(timer); };
  }, [orderId, waiting, settle]);

  // Lookup-only recovery: after reload, app switch or a mobile return, the server re-reads the provider if intent exists.
  async function refresh() {
    if (!orderId) return;
    const state = await lookupHosted(orderId);
    settle(state);
    if (state === 'NOT_SUBMITTED' && quote && Date.parse(quote.expiresAt) <= Date.now()) clear();
  }

  useEffect(() => {
    if (resumeOrderId || (sameProduct && quote && restored.attempt?.launched)) void run(refresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeOrderId]);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canStart || !productId || !productPreview || !policy || !consent) return;
    await run(async () => {
      // A new purchase after an ended attempt starts without the old outcome.
      setOutcome(null);
      setBuyerNeeded(false);
      setBuyer({ fullName: '', email: '', phoneNumber: '' });
      const priorInput = sameProduct && attempt?.input.acceptedPolicyVersion === policy ? attempt.input : null;
      const input = priorInput ?? { productId: productId.toUpperCase(), provider: 'portone' as const, billingCountry: 'KR',
        requestId: crypto.randomUUID(), acceptedPolicyVersion: policy };
      save({ input, launched: false });
      let next: HostedQuote;
      try {
        next = await readHostedQuote(input);
      } catch (error) {
        // A refused or closed order leaves nothing to resume. The visitor can retry later or pick another method.
        // 동의 전 거절(RequiredAgreementRedirect)도 서버 주문이 없어 이어서 열 것이 없다. 다시 보내지 않도록 비운다.
        if (error instanceof HostedQuoteRefused || error instanceof HostedUnavailable
          || error instanceof RequiredAgreementRedirect) clear();
        throw error;
      }
      if (!mounted.current) return;
      const nextAttempt = { input, launched: false, quote: next };
      save(nextAttempt);
      // A changed quote must be displayed and confirmed before opening the PG window.
      if (next.amount !== productPreview.amount || next.name !== productPreview.name) return;
      const entry = await readHostedCheckout(next, input.productId);
      await launchPayment(entry, next, nextAttempt);
    });
  }

  async function launchPayment(entry: HostedCheckout, launchQuote: HostedQuote, savedAttempt?: HostedAttempt,
    buyerDetails?: typeof buyer) {
    if (!mounted.current) return;
    if (entry.sdk.buyer === 'NAME_EMAIL_PHONE' && !buyerDetails) {
      setBuyerNeeded(true);
      return;
    }
    const request = buildHostedPaymentRequest(entry, launchQuote, { origin: window.location.origin, language, mobile: mobileBrowser(),
      buyer: entry.sdk.buyer === 'NAME_EMAIL_PHONE' ? buyerDetails : undefined });
    if (typeof window.PortOne?.requestPayment !== 'function' && !await portOneService.initialize()) throw new Error('SDK_UNAVAILABLE');
    if (!mounted.current) return;
    // Saved before launch: a mobile REDIRECTION leaves this page, and the return resumes by order.
    if (savedAttempt) save({ ...savedAttempt, launched: true });
    setOutcome(null);
    const response: unknown = await window.PortOne.requestPayment(request);
    const result = readHostedResponse(response, entry.sdk.paymentId);
    if (mounted.current && result.kind === 'CONFIRM') setConfirming(true);
    // The token stays in memory and goes only to the server in a POST body.
    const state = result.kind === 'CONFIRM'
      ? await confirmHosted(launchQuote.orderId, { paymentId: entry.sdk.paymentId, txId: result.txId, paymentToken: result.paymentToken,
        continuation: entry.continuation })
      : result.kind === 'NOT_PAID' ? await readHostedStatus(launchQuote.orderId) : await lookupHosted(launchQuote.orderId);
    settle(state);
  }

  async function startPayment() {
    const savedQuote = quote; const savedProduct = productId; const savedAttempt = attempt; const reopenOrder = resumeOrderId;
    const fromQuote = Boolean(canPay && savedQuote && savedProduct && savedAttempt);
    if (!fromQuote && !(canReopen && reopenOrder)) return;
    await run(async () => {
      // Every launch re-reads the owned server checkout, which re-runs entry authorization and releases settings only
      // while the order is not submitted. A reopen rebuilds the launch from that response alone.
      const buyerDetails = buyerNeeded ? buyer : undefined;
      if (fromQuote && savedQuote && savedProduct) {
        const entry = await readHostedCheckout(savedQuote, savedProduct.toUpperCase());
        await launchPayment(entry, savedQuote, savedAttempt ?? undefined, buyerDetails);
      } else if (reopenOrder) {
        const reopened = await readHostedCheckoutForOrder(reopenOrder, productName ?? (() => null));
        await launchPayment(reopened.entry, reopened.quote, undefined, buyerDetails);
      }
    });
  }

  const orderSummary = summary && (
    <dl aria-live="polite" aria-atomic="true" className={`space-y-3 rounded-2xl border p-4 sm:p-5 ${styles.quoteCard}`}>
      <div>
        <dt className="text-xs font-medium text-gray-600">{ko ? '구매 상품' : 'Product'}</dt>
        <dd className="mt-1 break-words text-base font-semibold text-gray-900">{summary.name}</dd>
      </div>
      <div className={`flex flex-wrap justify-between gap-x-4 gap-y-1 border-t pt-3 ${styles.priceRow}`}>
        <dt className="text-sm font-medium text-gray-700">{ko ? '결제 금액' : 'Total'}</dt>
        <dd className={`text-xl font-bold ${styles.amount}`}>
          {summary.amount.toLocaleString(ko ? 'ko-KR' : 'en-US')}{ko ? '원' : ' KRW'}
        </dd>
      </div>
    </dl>
  );

  if (showConsent) {
    const refundLanguage = ko ? 'ko' : 'en';
    const cardRefund = WEB_CARD_REFUND_POLICY[refundLanguage];
    return (
      <Dialog isOpen onClose={() => { if (!inFlight.current) onClose(); }}
        title={ko ? '별사탕 결제 동의' : 'Star candy payment consent'} size="md" contentClassName="overflow-y-auto">
        <Dialog.Content className="space-y-4">
          {orderSummary}
          <div className={`space-y-2 text-sm text-gray-700 ${styles.consentCopy}`}>
            <p>{cardRefund.summary} {cardRefund.restriction}</p>
            <Link href={`/${refundLanguage}/terms/${WEB_CARD_REFUND_SECTION}`} target="_blank" rel="noopener noreferrer"
              className={`inline-block font-medium underline underline-offset-2 ${styles.policyLink}`}>
              {cardRefund.title}
            </Link>
          </div>
          <form onSubmit={start} className="space-y-4">
            <label className={`flex cursor-pointer items-start gap-3 rounded-xl border border-gray-200 p-3 text-sm text-gray-700 ${styles.consentCopy}`}>
              <input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)}
                disabled={busy} className={`mt-0.5 h-4 w-4 shrink-0 focus-visible:ring-2 ${styles.consentInput}`} />
              {t('payment_terms_notice')}
            </label>
            <button type="submit" disabled={!policy || !consent || busy || restored.failed}
              className={PRIMARY_BUTTON}>
              {t('confirm_payment')}
            </button>
          </form>
          {(restored.failed || !policy) && <p role="alert" className="text-sm text-red-700">{t('payment_error_occurred')}</p>}
        </Dialog.Content>
      </Dialog>
    );
  }

  return (
    <section aria-labelledby={headingId} onFocus={event => { focusedControl.current = event.target; }}
      className={`mx-auto w-full space-y-4 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6 ${styles.checkout}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} ref={heading} tabIndex={-1} className={`text-xl font-bold text-gray-900 focus:outline-none ${styles.sectionHeading}`}>
          {ko ? '별사탕 결제' : 'Star candy checkout'}
        </h2>
        <button type="button" disabled={busy} onClick={() => { if (!inFlight.current) onClose(); }}
          className={`rounded-lg px-3 text-sm font-medium text-gray-700 hover:bg-gray-100 focus-visible:ring-2 disabled:opacity-50 ${styles.action}`}>
          {ko ? '상품 목록으로' : 'Back to products'}
        </button>
      </div>
      <div className="space-y-4">
        {orderSummary}
        <p role="status" className={status
          ? `rounded-xl border px-4 py-3 text-sm font-medium leading-6 ${granted
            ? styles.success
            : 'border-gray-200 bg-gray-50 text-gray-800'}`
          : 'sr-only'}>{status}</p>
        {checkingCredit && <progress aria-label={checkingLabel} className={`block h-2 w-full ${styles.progress}`} />}
        {quote && !sameProduct && !status && (
          <p className="text-sm leading-6 text-gray-700">
            {ko ? '앞서 시작한 주문의 결제 상태를 확인해 주세요.' : 'Check the payment status of the order you started earlier.'}
          </p>
        )}
        {canStart && productPreview && !restored.failed && !busy && (
          <button type="button" onClick={() => { setConsent(false); setConsentOpen(true); }} className={PRIMARY_BUTTON}>
            {ko ? '다시 결제하기' : 'Try payment again'}
          </button>
        )}
        {(canPay || canReopen) && buyerNeeded && (
          <fieldset className="space-y-2 text-sm">
            <legend>{ko ? '결제사 요청 구매자 정보' : 'Buyer details requested by the payment provider'}</legend>
            {(['fullName', 'email', 'phoneNumber'] as const).map(field => (
              <label key={field} className="block">
                {field === 'fullName' ? (ko ? '이름' : 'Name') : field === 'email' ? (ko ? '이메일' : 'Email') : (ko ? '휴대폰 번호' : 'Phone')}
                <input value={buyer[field]} autoComplete="off" maxLength={field === 'email' ? 254 : 80}
                  type={field === 'email' ? 'email' : field === 'phoneNumber' ? 'tel' : 'text'}
                  onChange={event => setBuyer(current => ({ ...current, [field]: event.target.value }))}
                  className={`mt-1 block w-full rounded-lg border border-gray-200 px-3 py-2 focus-visible:ring-2 ${styles.action}`} />
              </label>
            ))}
          </fieldset>
        )}
        {canPay && (
          <button type="button" disabled={busy} onClick={() => { void startPayment(); }}
            className={PRIMARY_BUTTON}>
            {ko ? '결제창 열기' : 'Open payment window'}
          </button>
        )}
        {canReopen && <>
          <p className="text-sm leading-6 text-gray-600">{ko ? '이 주문은 아직 결제 승인 전입니다. 같은 주문으로 결제창을 다시 열 수 있습니다.'
            : 'This order is not yet confirmed. You can reopen the payment window for the same order.'}</p>
          <button type="button" disabled={busy} onClick={() => { void startPayment(); }}
            className={PRIMARY_BUTTON}>
            {ko ? '같은 주문으로 결제창 다시 열기' : 'Reopen the payment window for this order'}
          </button>
        </>}
        {orderId && (
          <button type="button" disabled={busy} onClick={() => { void run(refresh); }}
            className={`w-full rounded-xl border border-gray-300 px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 focus-visible:ring-2 disabled:opacity-50 ${styles.action}`}>
            {t('label_payment_status')}
          </button>
        )}
        {(unavailable || outcome === 'UNAVAILABLE' || (canStart && !productPreview)) && (
          <p role="alert" className="text-sm text-red-700">{ko
            ? '지금은 이 결제 수단을 사용할 수 없습니다. 잠시 후 다시 시도하거나 상품 목록으로 돌아가 다른 수단을 선택해 주세요.'
            : 'This payment option is not available right now. Try again later or go back to the products to choose another method.'}</p>
        )}
        {(failed || !policy) && (
          <p role="alert" className="text-sm text-red-700">{t('payment_error_occurred')}</p>
        )}
      </div>
    </section>
  );
}
