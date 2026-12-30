// The same file is checked by tests/fixtures/crypto/check.py, which shares no code with this project.
import { assertEquals } from '@std/assert';
import type {
  DeviceRecord,
  Keyring,
  Plain,
  Revision,
} from '#altay/contract/revision.ts';
import { keyringData } from '#altay/crypto/associated.ts';
import { type Bytes, fromUtf8, toBase32 } from '#altay/crypto/bytes.ts';
import { pad, sealWithNonce } from '#altay/crypto/envelope.ts';
import { formatEtag, parseEtag } from '#altay/crypto/etag.ts';
import { writeKeyring } from '#altay/crypto/header.ts';
import { markOf } from '#altay/crypto/ids.ts';
import { KEYRING_LIMITS, openKeyring } from '#altay/crypto/keyring.ts';
import {
  collectionKeys,
  deriveKey,
  deviceKeys,
  importSealingKey,
  phraseKey,
} from '#altay/crypto/keys.ts';
import { parsePhrase } from '#altay/crypto/password.ts';
import { openRevision, prepareRevision } from '#altay/crypto/revision.ts';
import { nameObject, propsObject, uidTag } from '#altay/crypto/tags.ts';

type Vectors = {
  ids: { bytes: string; id: string }[];
  marks: { rev: string; mark: string }[];
  etags: { rev: string; replaces: string[]; etag: string }[];
  keys: {
    purpose: 'seal' | 'index' | 'login' | 'unlock';
    input: string;
    key: string;
  }[];
  passwords: {
    typed: string;
    username: string;
    salt: string;
    phrase: string;
    verifier: string;
    unlock: string;
  }[];
  roots: { index: string; seals: { key: string; root: string }[] };
  tags: { type: string; value: string | null; tag: string }[];
  revisions: {
    title: string;
    nonce: string;
    plain: Plain;
    associated: string;
    revision: Revision;
  }[];
  keyrings: {
    title: string;
    password: string;
    salt: string;
    nonce: string;
    keyring: Keyring;
    associated: string;
    record: DeviceRecord;
  }[];
};

const file = new URL('../fixtures/crypto/vectors.json', import.meta.url);
const vectors: Vectors = JSON.parse(await Deno.readTextFile(file));

const fromHex = (hex: string): Bytes => Uint8Array.fromHex(hex);

Deno.test('vectors: IDs, marks and ETags', async () => {
  for (const { bytes, id } of vectors.ids) {
    assertEquals(toBase32(fromHex(bytes)), id);
  }
  for (const { rev, mark } of vectors.marks) {
    assertEquals(await markOf(rev), mark);
  }
  for (const { rev, replaces, etag } of vectors.etags) {
    assertEquals(formatEtag({ rev, replaces }), etag);
    assertEquals(parseEtag(etag), { rev, replaces });
  }
});

Deno.test('vectors: keys and passwords', async () => {
  for (const { purpose, input, key } of vectors.keys) {
    assertEquals(await deriveKey(fromHex(input), purpose), fromHex(key));
  }
  for (const one of vectors.passwords) {
    const { typed, username, salt, verifier, unlock } = one;
    const phrase = parsePhrase(typed)!;
    const key = await phraseKey({ phrase, username }, fromHex(salt));
    assertEquals(key, fromHex(one.phrase));
    const keys = await deviceKeys(key);
    assertEquals(keys, { verifier, unlock: fromHex(unlock) });
  }
});

Deno.test('vectors: tags', async () => {
  const { index } = await collectionKeys(vectors.roots);
  const compute = (type: string, value: string | null) => {
    if (type === 'props') return propsObject(index);
    return type === 'name' ? nameObject(index, value!) : uidTag(index, value!);
  };
  for (const { type, value, tag } of vectors.tags) {
    assertEquals(await compute(type, value), tag);
  }
});

for (const { title, nonce, plain, associated, revision } of vectors.revisions) {
  Deno.test(`vectors: revision, ${title}`, async () => {
    const keys = await collectionKeys(vectors.roots);
    const prepared = await prepareRevision(keys.index, revision, plain);
    const sealed = await sealWithNonce(
      keys.seals.get(revision.key)!,
      fromHex(nonce),
      prepared.associated,
      prepared.plaintext,
    );
    assertEquals(fromUtf8(prepared.associated), associated);
    assertEquals({ ...prepared.fields, sealed }, revision);
    assertEquals(await openRevision(keys, revision), plain);
  });
}

for (const vector of vectors.keyrings) {
  const { title, password, salt, nonce, keyring, associated, record } = vector;
  Deno.test(`vectors: keyring, ${title}`, async () => {
    const { verifier, unlock } = await deviceKeys(
      await phraseKey(
        { phrase: parsePhrase(password)!, username: keyring.username },
        fromHex(salt),
      ),
    );
    const data = keyringData({ ...record, verifier });
    const sealed = await sealWithNonce(
      await importSealingKey(unlock),
      fromHex(nonce),
      data,
      pad(writeKeyring(keyring), KEYRING_LIMITS),
    );
    assertEquals(fromUtf8(data), associated);
    assertEquals({ ...record, verifier, keyring: sealed }, record);
    assertEquals(await openKeyring(unlock, record), keyring);
  });
}
