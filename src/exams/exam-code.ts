import { randomInt } from 'node:crypto';

/** Letters and digits that can't be mistaken for each other (no 0/O, 1/I/L). */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 6;

/** A new random exam code, stored without the dash, e.g. K7M2QX. */
export function newExamCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/**
 * The stored form of what someone typed: upper case, without dashes or spaces.
 * Null when it can't be a code.
 */
export function normalizeExamCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '');
  if (code.length !== CODE_LENGTH) return null;
  return [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : null;
}

/** True when a save failed only because the code was taken. */
export function isCodeClash(err: unknown) {
  const e = err as { code?: number; keyPattern?: Record<string, unknown> } | null;
  return e?.code === 11000 && !!e.keyPattern && 'code' in e.keyPattern;
}
