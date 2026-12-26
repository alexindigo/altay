// Values that people type: what can be used, and in which form it is stored.
import { invalid } from './refusal.ts';
import { type Color, type FieldName, MAX_NAME, USERNAME } from './types.ts';

/** Far more than anyone types, and little enough to hash. */
const MAX_PASSWORD = 1000;

const lengthOf = (text: string) => [...text].length;

/** The name of a person, a device, a calendar or an address book. */
export function cleanName(text: string, field: FieldName = 'name'): string {
  const name = text.trim();
  const usable = name !== '' && lengthOf(name) <= MAX_NAME &&
    name.isWellFormed() && !/\p{Cc}/u.test(name);
  if (!usable) throw invalid(field);
  return name;
}

/**
 * It is a part of the addresses that apps use. There, `.` and `..` would name another folder, and an app that
 * sends `%41` could mean `A`.
 */
export function cleanUsername(text: string): string {
  const username = text.normalize('NFC');
  const usable = USERNAME.test(username) && lengthOf(username) <= MAX_NAME &&
    username.isWellFormed() && !/^\.\.?$|%[0-9a-f]{2}/i.test(username);
  if (!usable) throw invalid('username');
  return username;
}

/** Two usernames that people would mix up have the same one. */
export function foldUsername(username: string): string {
  return username.normalize('NFKC').toLowerCase();
}

export function cleanColor(text: string): Color {
  const color = text.toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(color)) throw invalid('color');
  return color;
}

/** What an app chose. Apple apps add the opacity. `null` for anything that is not a color. */
export function shownColor(text: string | null): Color | null {
  return /^#[0-9a-f]{6}(?=([0-9a-f]{2})?$)/i.exec(text ?? '')?.[0]
    .toLowerCase() ?? null;
}

/** For hashing. The same password can arrive in different forms from different keyboards. */
export function cleanPassword(text: string, field: FieldName): string {
  const password = text.normalize('NFC');
  const usable = password !== '' && password.length <= MAX_PASSWORD &&
    password.isWellFormed();
  if (!usable) throw invalid(field);
  return password;
}
