import Link from 'next/link';
import styles from './WebCardRefundTerms.module.css';
import { WEB_CARD_REFUND_POLICY, WEB_CARD_REFUND_SECTION } from '@/lib/payment/web-card-refund-policy';

export function WebCardRefundTerms({ language, heading: Heading = 'h2' }: {
  language: keyof typeof WEB_CARD_REFUND_POLICY;
  heading?: 'h1' | 'h2';
}) {
  const policy = WEB_CARD_REFUND_POLICY[language];

  return (
    <section id={WEB_CARD_REFUND_SECTION} aria-labelledby="star-candy-refund-heading"
      className={`space-y-3 text-gray-800 ${styles.section}`}>
      <Heading id="star-candy-refund-heading" className="text-xl font-semibold text-gray-900">{policy.title}</Heading>
      <p>{policy.eligibility}</p>
      <p>{policy.restriction}</p>
      <p>{policy.exceptions}</p>
      <p>{policy.refund}</p>
      <p>
        {policy.instructions}{' '}
        <Link href={`/${language}/mypage/qna/new`} className="font-medium text-primary-600 underline">
          {policy.contact}
        </Link>
      </p>
      <p>{policy.loginHelp}</p>
    </section>
  );
}
