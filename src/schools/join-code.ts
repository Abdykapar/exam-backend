import { randomInt } from 'node:crypto';

/** No 0/O, 1/I/L: the code is often read aloud or copied by hand. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** e.g. "7KQ4M-XW2P" */
export function generateJoinCode(): string {
  const pick = (n: number) =>
    Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `${pick(5)}-${pick(4)}`;
}

/** Accepts lower case, spaces and a missing hyphen, as people type it. */
export function normalizeJoinCode(input: string): string {
  const raw = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return raw.length === 9 ? `${raw.slice(0, 5)}-${raw.slice(5)}` : raw;
}

export interface JoinCodeState {
  code?: string;
  enabled: boolean;
  expiresAt: Date | null;
  maxUses: number;
  uses: number;
}

export type JoinCodeProblem = 'off' | 'expired' | 'used_up';

/** Why this code can't be used to ask to join now, or null when it can. */
export function joinCodeProblem(jc: JoinCodeState, now = Date.now()): JoinCodeProblem | null {
  if (!jc.code || !jc.enabled) return 'off';
  if (jc.expiresAt && now >= jc.expiresAt.getTime()) return 'expired';
  if (jc.maxUses > 0 && jc.uses >= jc.maxUses) return 'used_up';
  return null;
}
