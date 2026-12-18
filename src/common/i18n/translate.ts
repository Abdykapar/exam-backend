import type { Locale } from './locale.js';
import { MESSAGES } from './messages.js';

/**
 * Messages are written in English where they are thrown and translated on the
 * way out, by looking the English text up in MESSAGES. A key may hold
 * {placeholders}: "Question {n}: {err}" matches "Question 3: Mark the correct
 * option", and {err} is itself translated. Text with no entry stays English.
 */

interface Template {
  re: RegExp;
  names: string[];
  ru: string;
  ky: string;
}

const exact = new Map<string, readonly [string, string]>();
const templates: Template[] = [];

for (const [en, [ru, ky]] of Object.entries(MESSAGES)) {
  const names = [...en.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  if (!names.length) {
    exact.set(en, [ru, ky]);
    continue;
  }
  const source = en
    .split(/\{\w+\}/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('(.+?)');
  templates.push({ re: new RegExp(`^${source}$`, 's'), names, ru, ky });
}

/** Placeholders whose value is another message, translated in turn. */
const NESTED = new Set(['err']);

export function translate(message: string, locale: Locale): string {
  if (locale === 'en' || !message) return message;
  const pick = (pair: readonly [string, string]) =>
    locale === 'ru' ? pair[0] : pair[1];

  const found = exact.get(message);
  if (found) return pick(found);

  for (const t of templates) {
    const m = t.re.exec(message);
    if (!m) continue;
    const values = Object.fromEntries(
      t.names.map((name, i) => [
        name,
        NESTED.has(name) ? translate(m[i + 1], locale) : m[i + 1],
      ]),
    );
    return pick([t.ru, t.ky]).replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '');
  }

  // Several messages joined with "; " (e.g. one per row of a bulk save)
  if (message.includes('; ')) {
    return message
      .split('; ')
      .map((part) => translate(part, locale))
      .join('; ');
  }
  return message;
}
