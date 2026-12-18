import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { localeOf } from './locale.js';
import { translate } from './translate.js';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SUBDOMAIN_MESSAGES } from '../../schools/subdomain.js';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter.js';

const SRC = join(import.meta.dirname, '../..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') ? [path] : [];
  });
}

/** User-facing English text in the code: thrown messages and problem lists. */
function englishMessages(): string[] {
  const found = new Set<string>();
  const literal = String.raw`(['"\`])((?:\\.|(?!\1)[^\\])*?)\1`;
  const contexts = [
    new RegExp(String.raw`(?:Exception|SeatingError|InvalidImageError)\(\s*` + literal, 'g'),
    new RegExp(String.raw`message:\s*` + literal, 'g'),
    new RegExp(String.raw`\berr\(\s*` + literal, 'g'),
    new RegExp(String.raw`const (?:WRONG_CODE|CODE_MSG) =\s*` + literal, 'g'),
  ];
  for (const file of sources(SRC)) {
    if (file.includes(join('common', 'i18n'))) continue;
    const text = readFileSync(file, 'utf8');
    for (const re of contexts) {
      for (const m of text.matchAll(re)) {
        // Fill template parts with a sample value, as they would be at run time
        found.add(m[2].replace(/\$\{[^}]*\}/g, '7').replace(/\\(.)/g, '$1'));
      }
    }
    for (const m of text.matchAll(/^\s+(?:unknown|off|expired|used_up): '([^']+)'/gm)) found.add(m[1]);
  }
  for (const m of Object.values(SUBDOMAIN_MESSAGES)) found.add(m);
  return [...found].filter((m) => /[a-z]{3}/.test(m));
}

describe('message translations', () => {
  const messages = englishMessages();

  it('finds the messages in the code', () => {
    expect(messages.length).toBeGreaterThan(130);
  });

  it.each(messages)('translates %s', (message) => {
    expect(translate(message, 'ru')).not.toBe(message);
    expect(translate(message, 'ky')).not.toBe(message);
    expect(translate(message, 'ru')).toMatch(/[а-яё]/i);
  });

  it('leaves English as it is', () => {
    expect(translate('Exam not found', 'en')).toBe('Exam not found');
  });

  it('fills in the changing parts', () => {
    expect(translate('Up to 5000 students per file', 'ru')).toBe(
      'В одном файле может быть не больше 5000 учеников',
    );
    expect(translate('Room "7a" is listed twice', 'ky')).toBe('«7a» бөлмөсү эки жолу жазылган');
  });

  it('translates nested and joined messages', () => {
    expect(translate('Question 3: Mark the correct option', 'ru')).toBe(
      'Вопрос 3: Отметьте правильный вариант',
    );
    expect(
      translate('Row 1: Options cannot be empty; Row 4: Question text is required', 'ky'),
    ).toBe('1-сап: Жооп варианттары бош болбошу керек; 4-сап: Суроонун текстин жазыңыз');
  });

  it('keeps text it does not know', () => {
    expect(translate('email must be an email', 'ru')).toBe('email must be an email');
  });
});

describe('localeOf', () => {
  const req = (cookie?: string) => ({ headers: cookie === undefined ? {} : { cookie } });

  it('reads the locale cookie', () => {
    expect(localeOf(req('a=1; locale=ky; b=2'))).toBe('ky');
    expect(localeOf(req('locale=ru'))).toBe('ru');
  });

  it('falls back to English', () => {
    expect(localeOf(req())).toBe('en');
    expect(localeOf(req('locale=de'))).toBe('en');
    expect(localeOf(req('mylocale=ru'))).toBe('en');
  });
});

describe('error responses', () => {
  const send = (exception: unknown, cookie?: string) => {
    let body: unknown;
    const res = { status: () => ({ json: (b: unknown) => (body = b) }) };
    const host = {
      switchToHttp: () => ({
        getResponse: () => res,
        getRequest: () => ({ headers: cookie ? { cookie } : {} }),
      }),
    };
    new AllExceptionsFilter().catch(exception, host as never);
    return body;
  };

  it('answers in the language of the locale cookie', () => {
    expect(send(new NotFoundException('Exam not found'), 'locale=ky')).toEqual({
      success: false,
      message: 'Экзамен табылган жок',
    });
    expect(send(new NotFoundException('Exam not found'))).toEqual({
      success: false,
      message: 'Exam not found',
    });
  });

  it('passes an error code through', () => {
    const err = new BadRequestException({
      message: 'An album holds up to 300 photos. Start a new album.',
      code: 'album_full',
    });
    expect(send(err, 'locale=ru')).toEqual({
      success: false,
      message: 'В альбоме может быть не больше 300 фотографий. Создайте новый альбом.',
      code: 'album_full',
    });
  });
});
