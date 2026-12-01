import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGUAGES } from '@/config/settings';
import { LOGIN_ERROR_REASONS, loginErrorPath, loginErrorReason, providerErrorReason } from '@/utils/login-error';

describe('login error reasons', () => {
  it('reads only known reasons from the address', () => {
    for (const reason of LOGIN_ERROR_REASONS) expect(loginErrorReason(reason)).toBe(reason);
    for (const value of [null, undefined, '', 'x', 'toString', '<b>x</b>', 'CANCELLED']) expect(loginErrorReason(value)).toBe('exchange_failed');
  });

  it.each([
    ['access_denied', 'cancelled'], ['user_cancelled_authorize', 'cancelled'], ['user_cancelled_login', 'cancelled'],
    ['server_error', 'exchange_failed'], ['bad_oauth_state', 'exchange_failed'], ['not_user_cancelled', 'exchange_failed'], ['', 'exchange_failed'], [null, 'exchange_failed'], [undefined, 'exchange_failed'],
  ] as const)('a provider error %s is %s', (error, reason) => {
    expect(providerErrorReason({ error })).toBe(reason);
  });

  it.each(['user_banned', 'signup_disabled', 'provider_email_needs_verification', 'email_exists'])('an account that is refused (%s) did not cancel', (code) => {
    expect(providerErrorReason({ error: 'access_denied', error_code: code })).toBe('exchange_failed');
  });

  it('reads the first of repeated values, as the callback pages receive them', () => {
    expect(providerErrorReason({ error: ['access_denied', 'x'] })).toBe('cancelled');
    expect(providerErrorReason({ error: ['access_denied'], error_code: ['user_banned'] })).toBe('exchange_failed');
    expect(providerErrorReason({ error: 'access_denied', error_code: '' })).toBe('cancelled');
    expect(providerErrorReason({})).toBe('exchange_failed');
  });

  it('builds the path with or without a language', () => {
    expect(loginErrorPath('cancelled', 'zh-cn')).toBe('/zh-cn/login/error?reason=cancelled');
    expect(loginErrorPath('exchange_failed')).toBe('/login/error?reason=exchange_failed');
  });

  it('every language has every text', () => {
    const keys = ['title', 'exchange', 'cancelled_title', 'cancelled', 'check', 'signed_in', 'retry', 'reset_title', 'reset_text', 'reset_button', 'resetting', 'code'].map((key) => `login_failed_${key}`);
    const english = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'public/locales/en.json'), 'utf8'));
    for (const language of SUPPORTED_LANGUAGES) {
      const texts = JSON.parse(fs.readFileSync(path.join(process.cwd(), `public/locales/${language}.json`), 'utf8'));
      for (const key of keys) {
        expect([language, key, typeof texts[key], texts[key]?.trim().length > 0]).toEqual([language, key, 'string', true]);
        if (language !== 'en' && key !== 'login_failed_code') expect([language, key, texts[key] === english[key]]).toEqual([language, key, false]);
      }
    }
  });
});
