// Names and UIDs as keyed tags, so that a stolen disk does not show them. See the Home-Facade API, section 5.3.
import type { Plain } from '#altay/contract/revision.ts';
import { toBase32, toUtf8 } from './bytes.ts';

/** `name` is the last path segment after one percent-decoding. */
export function isItemName(name: string): boolean {
  return name !== '' && name.isWellFormed() && !/[/\0]/.test(name);
}

export async function nameObject(
  index: CryptoKey,
  name: string,
): Promise<string> {
  if (!isItemName(name)) throw new TypeError('not an item name');
  return await tag(index, `name\0${name}`);
}

export async function propsObject(index: CryptoKey): Promise<string> {
  return await tag(index, 'props\0');
}

export async function uidTag(index: CryptoKey, uid: string): Promise<string> {
  return await tag(index, `uid\0${uid}`);
}

/** The `object` and `uidTag` that belong to this content. */
export async function tagsOf(
  index: CryptoKey,
  plain: Plain,
): Promise<{ object: string; uidTag: string | null }> {
  if (plain.kind === 'props') {
    return { object: await propsObject(index), uidTag: null };
  }
  const object = await nameObject(index, plain.name);
  if (plain.kind === 'deleted' || plain.uid === null) {
    return { object, uidTag: null };
  }
  return { object, uidTag: await uidTag(index, plain.uid) };
}

async function tag(index: CryptoKey, text: string): Promise<string> {
  const mac = await crypto.subtle.sign('HMAC', index, toUtf8(text));
  return toBase32(new Uint8Array(mac).slice(0, 16));
}
