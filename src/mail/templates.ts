import type { Mail } from './mail.service.js';

export type Locale = 'en' | 'ky' | 'ru';
export type CodePurpose = 'verify' | 'reset';

interface CodeCopy {
  subject: (code: string) => string;
  greeting: (name: string) => string;
  intro: string;
  expires: (minutes: number) => string;
  ignore: string;
}

const en: Record<CodePurpose, CodeCopy> = {
  verify: {
    subject: code => `${code} is your Bilim confirmation code`,
    greeting: name => `Hi ${name},`,
    intro: 'Enter this code on Bilim to confirm your email address:',
    expires: m => `The code expires in ${m} minutes.`,
    ignore: "If you didn't create a Bilim account, you can ignore this email.",
  },
  reset: {
    subject: code => `${code} is your Bilim password reset code`,
    greeting: name => `Hi ${name},`,
    intro: 'Enter this code on Bilim to choose a new password:',
    expires: m => `The code expires in ${m} minutes.`,
    ignore: "If you didn't ask to reset your password, you can ignore this email. Your password stays the same.",
  },
};

// TODO(i18n): Kyrgyz and Russian copies are English until translated (same as messages/ky.json, ru.json).
const COPY: Record<Locale, Record<CodePurpose, CodeCopy>> = { en, ky: en, ru: en };

export const escape = (s: string) =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A short email that carries a 6-digit code. */
export function codeEmail(opts: {
  to: string;
  name: string;
  code: string;
  purpose: CodePurpose;
  locale: Locale;
  minutes: number;
}): Mail {
  const c = COPY[opts.locale][opts.purpose];
  const text = [
    c.greeting(opts.name),
    '',
    c.intro,
    '',
    opts.code,
    '',
    c.expires(opts.minutes),
    c.ignore,
    '',
    'Bilim · bilim.biz',
  ].join('\n');
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f2f6f5;font-family:Arial,Helvetica,sans-serif;color:#0b1f1a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:16px;padding:32px">
<tr><td style="font-size:20px;font-weight:800;color:#0e7c66;padding-bottom:20px">Bilim</td></tr>
<tr><td style="font-size:16px;line-height:24px">${escape(c.greeting(opts.name))}</td></tr>
<tr><td style="font-size:16px;line-height:24px;padding-top:8px">${escape(c.intro)}</td></tr>
<tr><td style="padding:24px 0"><div style="font-size:34px;font-weight:800;letter-spacing:8px;text-align:center;background:#f2f6f5;border-radius:12px;padding:16px 0">${opts.code}</div></td></tr>
<tr><td style="font-size:14px;line-height:22px;color:#4a5f59">${escape(c.expires(opts.minutes))}<br>${escape(c.ignore)}</td></tr>
<tr><td style="font-size:12px;color:#6f847e;padding-top:24px">Bilim · bilim.biz</td></tr>
</table></td></tr></table></body></html>`;
  return { to: opts.to, subject: c.subject(opts.code), text, html };
}

/** Picks the site language from the request's `locale` cookie (set by the language switcher). */
export function localeFromCookie(cookieHeader: string | undefined): Locale {
  const m = /(?:^|;\s*)locale=(en|ky|ru)(?:;|$)/.exec(cookieHeader ?? '');
  return (m?.[1] as Locale) ?? 'en';
}
