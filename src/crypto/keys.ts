// All keys come through HKDF from random roots, or from what a slow derivation makes of a device password. See the
// Home-Facade API, sections 5.1 and 6.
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
import { type Cost, type Login, PHRASE_COST, stretch } from './scrypt.ts';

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
  if (input.length !== ROOT_BYTES) {
    throw new TypeError('wrong key input length');
  }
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

/** `K_phrase`, the slow part. `salt` belongs to the installation. */
export function phraseKey(
  login: Login,
  salt: Bytes,
  cost: Cost = PHRASE_COST,
): Promise<Bytes> {
  return stretch(login, salt, cost, ROOT_BYTES);
}

/** From `phraseKey`. */
export async function deviceKeys(key: Bytes): Promise<DeviceKeys> {
  const login = await deriveKey(key, 'login');
  return {
    verifier: toBase64(await sha256(login)),
    unlock: await deriveKey(key, 'unlock'),
  };
}
