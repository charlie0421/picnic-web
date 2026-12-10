'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Dialog } from '@/components/ui/Dialog';
import { portOneService } from '@/lib/payment/portone';
import { openReviewWindow } from '@/lib/payment/portone-hosted/review-window';
import {
  isRequiredAgreementResult,
  redirectIfAgreementRequired,
  redirectToRequiredAgreement,
} from '@/lib/required-agreement/handle-required-agreement';
import { WEB_CARD_REFUND_POLICY, WEB_CARD_REFUND_SECTION } from '@/lib/payment/web-card-refund-policy';
import styles from './PortOneHostedCheckout.module.css';

type Props = { productId: string; preview: { name: string; amount: number }; language: string;
  t: (key: string) => string; onClose: () => void };

export function PortOneReviewWindow({ productId, preview, language, t, onClose }: Props) {
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(false);
  const inFlight = useRef(false);
  const ko = language === 'ko';
  const policyLanguage = ko ? 'ko' : 'en';
  const policy = WEB_CARD_REFUND_POLICY[policyLanguage];
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function launch() {
    if (!consent || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const request = await openReviewWindow(productId, preview.amount);
      // 필수 약관 동의 전(PICNIC-3353): 결제창을 열지 않고 동의 화면으로 간다. 실패 문구는 띄우지 않는다.
      if (isRequiredAgreementResult(request)) {
        redirectToRequiredAgreement();
        return;
      }
      // 그 밖의 code(동의 상태 조회 실패 등)는 결제창 설정이 아니므로 평소 실패로 보여 준다.
      if (!request || 'code' in request || !active.current) throw Error('UNAVAILABLE');
      if (typeof window.PortOne?.requestPayment !== 'function' && !await portOneService.initialize()) throw Error('SDK_UNAVAILABLE');
      if (!active.current) return;
      // The pinned KG TEST channel uses manual approval. Never forward any token returned by the SDK.
      await window.PortOne.requestPayment({ ...request, currency: 'KRW', payMethod: 'CARD', productType: 'PRODUCT_TYPE_DIGITAL',
        windowType: { pc: 'IFRAME', mobile: 'REDIRECTION' },
        customer: { fullName: '피크닉테스트', email: 'reviewer@example.com', phoneNumber: '01000000000' },
        redirectUrl: window.location.origin + '/portone-return.html?lang=' + encodeURIComponent(language) });
      if (active.current) onClose();
    } catch {
      // 동의 전 회원의 액션 POST 는 미들웨어가 JSON 403 으로 거절해 Next 가 일반 오류로 던진다(PICNIC-3353).
      // 동의 상태를 다시 읽어, 동의 화면으로 보냈으면 실패 문구 없이 멈춘다.
      // 상태를 읽지 못함(unavailable)과 동의와 무관한 실패는 평소 실패 문구로 보여 준다.
      if (await redirectIfAgreementRequired() === 'redirected') return;
      if (active.current) setFailed(true);
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(false);
    }
  }

  if (busy) return <p role="status" className="text-center">{t('processing')}</p>;
  return <Dialog isOpen onClose={onClose} title={ko ? '별사탕 결제 동의' : 'Star candy payment consent'} size="md" contentClassName="overflow-y-auto">
    <Dialog.Content className="space-y-4">
      <p className="font-semibold">{preview.name} · {preview.amount.toLocaleString('ko-KR')}{ko ? '원' : ' KRW'}</p>
      <p>{ko ? '카드사 목록을 확인한 뒤 결제창을 닫아 주세요.' : 'Close the payment window after checking the card issuers.'}</p>
      <p className="text-sm">{policy.summary} {policy.restriction}{' '}
        <Link href={`/${policyLanguage}/terms/${WEB_CARD_REFUND_SECTION}`} target="_blank" rel="noopener noreferrer" className="underline">{policy.title}</Link>
      </p>
      <label className="flex items-start gap-3"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />{t('payment_terms_notice')}</label>
      <button type="button" disabled={!consent} onClick={() => void launch()}
        className={`w-full rounded-xl px-4 py-3 font-semibold text-white disabled:opacity-50 ${styles.primaryAction}`}>
        {ko ? 'TEST 결제창 열기' : 'Open TEST payment window'}
      </button>
      {failed && <p role="alert">{ko ? '결제창을 열 수 없습니다. 상품 목록을 새로고침한 뒤 다시 시도해 주세요.' : 'Refresh the product list and try again.'}</p>}
    </Dialog.Content>
  </Dialog>;
}
