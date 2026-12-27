// The one place that knows apps by name. Everything else gives every app the same answers. An app belongs here only
// when it has a mistake that nothing else can keep it from.

/** The User-Agent of KDE's calendars and contacts, without a version (KDAV 6.31 to 6.34). */
const KDE = 'KDE DAV groupware client';

/**
 * Whether an app lists everything again after its sync token was refused.
 *
 * KDE does not: it sends the same token again at every refresh, forever, and shows no changes and no message. Altay
 * refuses all tokens after a restart. So KDE hears nothing of tokens. It then compares `getctag`, and lists when that
 * is another one.
 */
export function recoversFromRefusedToken(headers: Headers): boolean {
  return !headers.get('user-agent')?.startsWith(KDE);
}
