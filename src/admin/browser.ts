// What a browser is called in the list of signed-in browsers, and the cookie that it keeps.
import {
  randomBytes,
  sha256,
  toBase32,
  toBase64,
  toUtf8,
} from '#altay/crypto/bytes.ts';

const BROWSERS: [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, 'Edge'],
  [/\b(OPR|Opera)\//, 'Opera'],
  [/\bVivaldi\//, 'Vivaldi'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\bCriOS\//, 'Chrome'],
  [/\bChromium\//, 'Chromium'],
  [/\bChrome\//, 'Chrome'],
  [/\bSafari\//, 'Safari'],
];

/** iPhone and Android before the systems that they also name. */
const SYSTEMS: [RegExp, string][] = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bMac OS X\b|\bMacintosh\b/, 'Mac'],
  [/\bLinux\b/, 'Linux'],
];

/** Such as `Firefox on Linux`. Only words from the lists above, never what was sent. */
export function browserName(userAgent: string | null): string {
  const find = (list: [RegExp, string][]) =>
    list.find(([pattern]) => pattern.test(userAgent ?? ''))?.[1];
  const [browser, system] = [find(BROWSERS), find(SYSTEMS)];
  if (browser === undefined) {
    return system === undefined ? 'A browser' : `A browser on ${system}`;
  }
  return system === undefined ? browser : `${browser} on ${system}`;
}

/** 32 random bytes. */
export function newSecret(): string {
  return toBase32(randomBytes(32));
}

/** Random text needs no slow hash. */
export async function hashSecret(secret: string): Promise<string> {
  return toBase64(await sha256(toUtf8(secret)));
}

/**
 * A browser refuses to replace a cookie that needs encryption over a connection without it. So there is one for each,
 * and a page over HTTPS never uses one that was sent in the clear.
 */
const nameOf = (encrypted: boolean) => encrypted ? '__Secure-altay' : 'altay';

const PATH = '/api/v1/';
/** The most that browsers allow. It begins anew whenever the pages are opened. */
const MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

export function sessionCookie(secret: string, encrypted: boolean): string {
  return cookie(secret, MAX_AGE_SECONDS, encrypted);
}

export function endedCookie(encrypted: boolean): string {
  return cookie('', 0, encrypted);
}

function cookie(value: string, age: number, encrypted: boolean): string {
  return `${nameOf(encrypted)}=${value}; Path=${PATH}; Max-Age=${age}; ` +
    `HttpOnly; SameSite=Strict${encrypted ? '; Secure' : ''}`;
}

/** `null` without one, or when it cannot be one of ours. */
export function secretIn(
  header: string | null,
  encrypted: boolean,
): string | null {
  const name = nameOf(encrypted);
  for (const part of (header ?? '').split(';')) {
    const equals = part.indexOf('=');
    if (part.slice(0, equals).trim() !== name) continue;
    const value = part.slice(equals + 1).trim();
    return /^[a-z2-7]{52}$/.test(value) ? value : null;
  }
  return null;
}
