import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

export const LOCALES = ['en', 'ru', 'ky'] as const;
export type Locale = (typeof LOCALES)[number];

const isLocale = (v: unknown): v is Locale => LOCALES.includes(v as Locale);

/**
 * The language the person chose on the site. The web app keeps it in the
 * "locale" cookie (no locale in the URL), and the browser sends that cookie
 * with every /api request. English when there is none, as on the site.
 */
export function localeOf(req: { headers?: Record<string, unknown> }): Locale {
  const cookie = req.headers?.cookie;
  if (typeof cookie !== 'string') return 'en';
  const value = /(?:^|;\s*)locale=([^;]*)/.exec(cookie)?.[1];
  return isLocale(value) ? value : 'en';
}

/** The request's locale, for controllers that build files or messages. */
export const Lang = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Locale =>
    localeOf(ctx.switchToHttp().getRequest()),
);
