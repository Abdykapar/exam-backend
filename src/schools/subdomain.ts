/** 3–31 characters: letters, digits and single hyphens, not at the start or end. */
const SUBDOMAIN_RE = /^[a-z0-9](-?[a-z0-9]){2,30}$/;

/** Names the platform uses or may use itself, or that could pass for it. */
export const RESERVED_SUBDOMAINS: ReadonlySet<string> = new Set([
  'www', 'api', 'admin', 'administrator', 'app', 'mail', 'email', 'smtp', 'imap', 'pop', 'mx',
  'ns', 'ns1', 'ns2', 'dns', 'ftp', 'bilim', 'static', 'cdn', 'assets', 'media', 'img', 'images',
  'files', 'uploads', 'dashboard', 'login', 'logout', 'register', 'signup', 'signin', 'auth',
  'account', 'accounts', 'help', 'support', 'status', 'docs', 'blog', 'news', 'school', 'schools',
  'exam', 'exams', 'test', 'tests', 'dev', 'staging', 'stage', 'beta', 'demo', 'preview', 'local',
  'localhost', 'internal', 'root', 'system', 'security', 'billing', 'pay', 'payment', 'shop',
  'store', 'official', 'team', 'staff', 'moderator', 'owner', 'webmail', 'portal',
]);

export const normalizeSubdomain = (s: string) => s.trim().toLowerCase();

export type SubdomainProblem = 'format' | 'reserved';

/** Why this (normalized) subdomain can't be used, or null when its format is fine. */
export function subdomainProblem(sub: string): SubdomainProblem | null {
  if (!SUBDOMAIN_RE.test(sub)) return 'format';
  if (RESERVED_SUBDOMAINS.has(sub)) return 'reserved';
  return null;
}

export const SUBDOMAIN_MESSAGES: Record<SubdomainProblem | 'taken', string> = {
  format:
    'Use 3–31 letters, digits and hyphens; it must start and end with a letter or digit, without double hyphens',
  reserved: 'This address is reserved. Please choose another one',
  taken: 'This address is already taken',
};

/**
 * The subdomain in a host name under the base domain, e.g. "lyceum12" for
 * "lyceum12.bilim.biz". Null for the base domain itself, www, nested names and other domains.
 */
export function subdomainOfHost(host: string, baseDomain: string): string | null {
  const h = host.trim().toLowerCase().replace(/\.$/, '').replace(/:\d+$/, '');
  const base = baseDomain.toLowerCase();
  if (!h.endsWith(`.${base}`)) return null;
  const sub = h.slice(0, -(base.length + 1));
  if (!sub || sub.includes('.') || sub === 'www') return null;
  return sub;
}
