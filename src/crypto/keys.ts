// All keys come from random roots through HKDF. See the Home-Facade API, sections 5.1 and 6.
import type { Id } from '#altay/contract/ids.ts';
import type { CollectionRoots } from '#altay/contract/revision.ts';
import {
  type Bytes,
  fromBase64,
  randomBytes,
  sha256,
  toBase64,
  toUtf8,
} from './bytes.ts';
import { isId } from './ids.ts';
import { PASSWORD_BYTES } from './password.ts';

export const ROOT_BYTES = 32;

type Purpose = 'seal' | 'index' | 'login' | 'unlock';

/** Ready to use, for one collection. */
export type CollectionKeys = {
  index: CryptoKey;
  seals: ReadonlyMap<Id, CryptoKey>;
};

/** What a device password gives. Home stores `unlock`; a Facade never does. */
export type DeviceKeys = { verifier: string; unlock: Bytes };

/** For seal roots and index roots. */
export function newRoot(): Bytes {
  return randomBytes(ROOT_BYTES);
}

/** HKDF-SHA-256 with 32 bytes of output. */
export async function deriveKey(
  input: Bytes,
  purpose: Purpose,
): Promise<Bytes> {
  const length = purpose === 'seal' || purpose === 'index'
    ? ROOT_BYTES
    : PASSWORD_BYTES;
  if (input.length !== length) throw new TypeError('wrong key input length');
  const root = await crypto.subtle.importKey('raw', input, 'HKDF', false, [
    'deriveBits',
  ]);
  const algorithm = {
    name: 'HKDF',
    hash: 'SHA-256',
    salt: toUtf8('altay/v1'),
    info: toUtf8(purpose),
  };
  return new Uint8Array(await crypto.subtle.deriveBits(algorithm, root, 256));
}

/** For `K_seal` and `K_unlock`. */
export async function importSealingKey(key: Bytes): Promise<CryptoKey> {
  if (key.length !== 32) throw new TypeError('wrong key length');
  return await crypto.subtle.importKey('raw', key, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
}

/** For `K_index`. */
export async function importIndexKey(key: Bytes): Promise<CryptoKey> {
  if (key.length !== 32) throw new TypeError('wrong key length');
  const algorithm = { name: 'HMAC', hash: 'SHA-256' };
  return await crypto.subtle.importKey('raw', key, algorithm, false, ['sign']);
}

export async function collectionKeys(
  roots: CollectionRoots,
): Promise<CollectionKeys> {
  const index = await importIndexKey(
    await deriveKey(fromBase64(roots.index), 'index'),
  );
  const seals = new Map<Id, CryptoKey>();
  for (const { key, root } of roots.seals) {
    if (!isId(key) || seals.has(key)) throw new TypeError('wrong key ID');
    seals.set(
      key,
      await importSealingKey(await deriveKey(fromBase64(root), 'seal')),
    );
  }
  return { index, seals };
}

export async function deviceKeys(password: Bytes): Promise<DeviceKeys> {
  const login = await deriveKey(password, 'login');
  return {
    verifier: toBase64(await sha256(login)),
    unlock: await deriveKey(password, 'unlock'),
  };
}
