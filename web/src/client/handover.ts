// How a profile or a password gets from this page to the phone: from which address, and whether this is the phone.

import type { Profile } from '../../../src/admin/types.ts';

/** What this browser runs on, as far as it matters for setting an app up. */
export type Here = 'iphone' | 'android' | 'other';

/** An iPad says that it is a Mac, but no Mac has a touch screen. */
export function whereAmI(
  { userAgent, maxTouchPoints }: { userAgent: string; maxTouchPoints: number },
): Here {
  if (/\b(iPhone|iPad|iPod)\b/.test(userAgent)) return 'iphone';
  if (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1) return 'iphone';
  return /\bAndroid\b/.test(userAgent) ? 'android' : 'other';
}

/** What iOS says about the signature of a profile, as far as Home can know it. */
export type SignatureSeen = 'verified' | 'not-verified' | 'not-signed';

export function signatureSeen(
  { signed, verifiedUntil }: Pick<Profile, 'signed' | 'verifiedUntil'>,
  now: number,
): SignatureSeen {
  if (!signed) return 'not-signed';
  return verifiedUntil !== null && now < verifiedUntil
    ? 'verified'
    : 'not-verified';
}

/** These lead every machine to itself. */
export function isOnlyHere(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/^\[|\]$|\.$/g, '');
  return name === 'localhost' || name.endsWith('.localhost') ||
    name === '::1' || name === '0.0.0.0' || name === '::' ||
    /^127(\.\d+){3}$/.test(name) || /^::ffff:7f/.test(name);
}

/**
 * Opens DAVx5 with everything filled in: `LoginActivity.loginInfoFromIntent` in its source takes the server, the username
 * and the password from it. `server`: such as `https://sync.example.com/`.
 */
export function davx5Address(
  { server, username, password }: {
    server: string;
    username: string;
    password: string;
  },
): string {
  const { host, pathname } = new URL(server);
  const login = [username, password].map(encodeURIComponent).join(':');
  return `davx5://${login}@${host}${pathname}`;
}
