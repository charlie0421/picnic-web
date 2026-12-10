'use client';

/**
 * 회원 웹 필수 약관 동의 화면 (PICNIC-3353).
 *
 * 미들웨어가 동의 전 회원을 이 화면으로 보낸다. 회원이 두 항목을 직접 체크해 제출하고,
 * 저장이 확인되면 원래 화면으로 돌아간다. 동의하지 않는 회원은 로그아웃하거나 탈퇴할 수 있다.
 * 모양은 로그인 화면(LoginScreen)을 따른다.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import Image from 'next/image';
import { useParams, useSearchParams } from 'next/navigation';
import { SUPPORTED_LANGUAGES } from '@/config/settings';
import { useLogout } from '@/lib/auth/logout';
import { useLanguageStore } from '@/stores/languageStore';
import { useRequiredAgreement } from './useRequiredAgreement';

const SUPPORTED = new Set<string>(SUPPORTED_LANGUAGES);

const CARD =
  'relative bg-white p-4 sm:p-6 md:p-8 rounded-xl sm:rounded-2xl md:rounded-3xl shadow-lg border border-gray-200';
const PRIMARY_BUTTON =
  'w-full rounded-lg bg-blue-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-gray-300';
const SECONDARY_BUTTON =
  'w-full rounded-lg border border-gray-300 bg-white px-4 py-3 text-sm font-semibold text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:text-gray-400';
const DANGER_BUTTON =
  'flex-1 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:cursor-not-allowed disabled:bg-gray-300';
const ALERT = 'rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700';
const NOTICE = 'rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-700';

function Spinner({ label }: { label: string }) {
  return (
    <div className='flex flex-col items-center justify-center py-10' role='status' aria-live='polite'>
      <div className='mb-4 h-10 w-10 animate-spin rounded-full border-b-2 border-t-2 border-primary-500' />
      <p className='text-sm text-gray-600'>{label}</p>
    </div>
  );
}

export default function RequiredAgreementScreen() {
  const { t, currentLanguage } = useLanguageStore();
  const params = useParams();
  const searchParams = useSearchParams();
  const pathLang = typeof params?.lang === 'string' ? params.lang : '';
  // 이동 경로는 지원 언어로만 만든다.
  const lang = SUPPORTED.has(pathLang) ? pathLang : SUPPORTED.has(currentLanguage) ? currentLanguage : 'en';
  const logout = useLogout();
  const screen = useRequiredAgreement({
    lang,
    returnTo: searchParams?.get('returnTo') ?? null,
    reason: searchParams?.get('reason') ?? null,
  });
  const {
    phase,
    identity,
    cause,
    notice,
    termsChecked,
    privacyChecked,
    submitting,
    withdrawing,
    busy,
  } = screen;

  // 패널이 열리고 닫힐 때 누르던 버튼이 사라져 포커스를 잃지 않게 옮긴다.
  const withdrawHeadingRef = useRef<HTMLHeadingElement>(null);
  const withdrawLinkRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef(false);
  const withdrawOpen = screen.withdrawOpen;
  useEffect(() => {
    if (withdrawOpen) {
      withdrawHeadingRef.current?.focus();
    } else if (returnFocusRef.current) {
      returnFocusRef.current = false;
      withdrawLinkRef.current?.focus();
    }
  }, [withdrawOpen]);

  const signOutButton = (
    <button type='button' className={SECONDARY_BUTTON} onClick={() => void logout()} disabled={busy}>
      {t('required_agreement_sign_out')}
    </button>
  );

  const shell = (children: ReactNode) => (
    <div className='min-h-screen bg-white flex flex-col'>
      <div className='flex-1 flex items-center justify-center p-3 sm:p-6 lg:p-8'>
        <div className='w-full max-w-sm sm:max-w-md'>
          <div className='mb-6 text-center'>
            <Image
              src='/images/logo.webp'
              alt='Picnic Logo'
              width={48}
              height={48}
              className='mx-auto h-12 w-12 sm:h-16 sm:w-16 drop-shadow-lg'
              priority
            />
          </div>
          <main className={CARD}>
            <h1 className='mb-2 text-center text-lg font-bold text-gray-900 sm:text-xl'>
              {t('required_agreement_title')}
            </h1>
            {children}
          </main>
        </div>
      </div>
    </div>
  );

  // 화면이 동작하는 계정과 계정 변경 안내. 다른 탭에서 계정을 바꾼 뒤에도 어느 계정인지 보이게
  // required·unavailable 이 함께 쓴다. 이메일이 없으면 이름, 이름도 없으면 `제공자 · id 앞 8자`를
  // 보여 준다(글자로만 렌더링). 세션에서 읽은 신원은 늘 값이 있다.
  const accountLine = identity?.accountLabel ? (
    <div className='rounded-lg bg-gray-50 px-3 py-2 text-sm'>
      <span className='text-gray-500'>{t('required_agreement_account_label')}</span>{' '}
      <span className='break-all font-medium text-gray-900'>{identity.accountLabel}</span>
    </div>
  ) : null;
  const sessionChangedNotice =
    notice === 'SESSION_CHANGED' ? (
      <p className={NOTICE} role='status'>
        {t('required_agreement_error_session_changed')}
      </p>
    ) : null;

  // 본인 탈퇴 입구와 두 단계 확인. 동의 상태와 무관하게 쓸 수 있어 required·unavailable 이 함께 쓴다.
  const withdrawSection = (
    <div className='border-t border-gray-100 pt-4 text-center'>
      {!screen.withdrawOpen ? (
        <button
          type='button'
          ref={withdrawLinkRef}
          className='text-xs text-gray-500 underline hover:text-gray-700 disabled:cursor-not-allowed disabled:opacity-50'
          onClick={screen.openWithdraw}
          disabled={busy}
        >
          {t('required_agreement_withdraw_link')}
        </button>
      ) : (
        <section
          className='space-y-3 rounded-lg border border-red-200 bg-red-50 p-4 text-left'
          aria-labelledby='required-agreement-withdraw-title'
        >
          <h2
            id='required-agreement-withdraw-title'
            ref={withdrawHeadingRef}
            tabIndex={-1}
            className='text-sm font-bold text-red-800 focus:outline-none'
          >
            {t('required_agreement_withdraw_title')}
          </h2>
          {/* 확인 단계에서 삭제될 계정을 밝힌다. */}
          {identity?.accountLabel && (
            <p className='text-sm text-red-800'>
              <span>{t('required_agreement_account_label')}</span>{' '}
              <span className='break-all font-semibold'>{identity.accountLabel}</span>
            </p>
          )}
          <p className='text-sm text-red-800'>{t('required_agreement_withdraw_warning')}</p>
          <label className='flex items-start gap-3 text-sm text-gray-800'>
            <input
              type='checkbox'
              className='mt-0.5 h-4 w-4 flex-shrink-0'
              checked={screen.withdrawAck}
              disabled={withdrawing}
              onChange={(event) => screen.setWithdrawAck(event.target.checked)}
            />
            <span>{t('required_agreement_withdraw_ack')}</span>
          </label>
          {screen.withdrawFailed && (
            <p className={ALERT} role='alert'>
              {t('required_agreement_withdraw_failed')}
            </p>
          )}
          {screen.withdrawFailed && screen.withdrawReloadable && (
            // 삭제 여부를 모른다. 새로 고치면 미들웨어가 실제 상태(삭제된 계정은 로그아웃)를 정한다.
            <button type='button' className={SECONDARY_BUTTON} onClick={screen.reloadPage} disabled={busy}>
              {t('required_agreement_retry')}
            </button>
          )}
          <div className='flex gap-2'>
            <button
              type='button'
              className={DANGER_BUTTON}
              onClick={() => void screen.confirmWithdraw()}
              disabled={!screen.withdrawAck || busy}
            >
              {t('required_agreement_withdraw_confirm')}
            </button>
            <button
              type='button'
              className='flex-1 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:text-gray-400'
              onClick={() => {
                returnFocusRef.current = true;
                screen.cancelWithdraw();
              }}
              disabled={busy}
            >
              {t('required_agreement_withdraw_cancel')}
            </button>
          </div>
        </section>
      )}
    </div>
  );
  if (phase === 'checking' || phase === 'signed-out') {
    return shell(<Spinner label={t('required_agreement_checking')} />);
  }

  if (phase === 'inactive') {
    return shell(
      <div className='space-y-4'>
        <p className={ALERT} role='alert'>
          {t('required_agreement_error_inactive')}
        </p>
        {signOutButton}
      </div>,
    );
  }

  if (phase === 'unavailable') {
    return shell(
      <div className='space-y-4'>
        <p className={ALERT} role='alert'>
          {cause === 'outcome-unknown'
            ? t('required_agreement_error_outcome_unknown')
            : t('required_agreement_error_unavailable')}
        </p>
        <button type='button' className={PRIMARY_BUTTON} onClick={screen.retry} disabled={busy}>
          {t('required_agreement_retry')}
        </button>
        {signOutButton}
        {/* 신원이 확인됐으면 상태 조회가 실패해도 약관을 읽고 탈퇴할 수 있다. 동의 제출은 하지 않는다. */}
        {identity && (
          <>
            {accountLine}
            {sessionChangedNotice}
            <div className='flex justify-center gap-4'>
              <a
                href={`/${lang}/terms`}
                target='_blank'
                rel='noopener noreferrer'
                className='text-xs font-semibold text-blue-600 hover:underline'
              >
                {t('required_agreement_view_terms')}
              </a>
              <a
                href={`/${lang}/privacy`}
                target='_blank'
                rel='noopener noreferrer'
                className='text-xs font-semibold text-blue-600 hover:underline'
              >
                {t('required_agreement_view_privacy')}
              </a>
            </div>
            {withdrawSection}
          </>
        )}
      </div>,
    );
  }

  if (phase === 'agreed') {
    // reason 이 없으면 훅이 이미 이동 중이다.
    if (!screen.reason) return shell(<Spinner label={t('required_agreement_checking')} />);
    return shell(
      <div className='space-y-4'>
        <button type='button' className={PRIMARY_BUTTON} onClick={screen.continueToReturn}>
          {t('required_agreement_continue')}
        </button>
        {signOutButton}
      </div>,
    );
  }

  // required
  const canSubmit = termsChecked && privacyChecked && !busy;
  return shell(
    <div className='space-y-5'>
      <p className='text-center text-sm text-gray-600'>{t('required_agreement_description')}</p>

      {accountLine}

      {sessionChangedNotice}

      <fieldset className='space-y-4' disabled={submitting}>
        <div>
          <label className='flex items-start gap-3 text-sm text-gray-800'>
            <input
              type='checkbox'
              className='mt-0.5 h-4 w-4 flex-shrink-0'
              checked={termsChecked}
              disabled={submitting}
              onChange={(event) => screen.setTermsChecked(event.target.checked)}
            />
            <span>{t('required_agreement_terms_label')}</span>
          </label>
          <a
            href={`/${lang}/terms`}
            target='_blank'
            rel='noopener noreferrer'
            className='ml-7 text-xs font-semibold text-blue-600 hover:underline'
          >
            {t('required_agreement_view_terms')}
          </a>
        </div>
        <div>
          <label className='flex items-start gap-3 text-sm text-gray-800'>
            <input
              type='checkbox'
              className='mt-0.5 h-4 w-4 flex-shrink-0'
              checked={privacyChecked}
              disabled={submitting}
              onChange={(event) => screen.setPrivacyChecked(event.target.checked)}
            />
            <span>{t('required_agreement_privacy_label')}</span>
          </label>
          <a
            href={`/${lang}/privacy`}
            target='_blank'
            rel='noopener noreferrer'
            className='ml-7 text-xs font-semibold text-blue-600 hover:underline'
          >
            {t('required_agreement_view_privacy')}
          </a>
        </div>
      </fieldset>

      {notice === 'INVALID' && (
        <p className={ALERT} role='alert'>
          {t('required_agreement_error_invalid')}
        </p>
      )}

      <button type='button' className={PRIMARY_BUTTON} onClick={() => void screen.submit()} disabled={!canSubmit}>
        {submitting ? t('required_agreement_submitting') : t('required_agreement_submit')}
      </button>

      {signOutButton}

      {withdrawSection}
    </div>,
  );
}
