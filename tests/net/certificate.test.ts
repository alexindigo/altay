import {
  assert,
  assertEquals,
  assertFalse,
  assertNotEquals,
} from '@std/assert';
import { Buffer } from 'node:buffer';
import {
  createHash,
  generateKeyPairSync,
  type KeyObject,
  X509Certificate,
} from 'node:crypto';
import {
  createLinkCredential,
  createPrivateKeyPem,
  derSignature,
  peerPin,
  pem,
  pinOf,
  pinOfCertificate,
  pinOfPrivateKey,
  readPrivateKey,
  samePin,
  signed,
  spkiOf,
} from '#altay/net/certificate.ts';
import { isPin } from '#altay/net/pairing-code.ts';
import {
  type Bytes,
  generalizedTime,
  integer,
  oid,
  sequence,
  set,
  tagged,
  utcTime,
  utf8,
} from '#altay/net/der.ts';

const raw = (cert: string) => new Uint8Array(new X509Certificate(cert).raw);

/** A certificate that shows `shown` and is signed by `signer`. */
async function forge(shown: KeyObject, signer: KeyObject, version: 1 | 3) {
  const algorithm = sequence(oid('1.2.840.10045.4.3.2'));
  const name = sequence(set(sequence(oid('2.5.4.3'), utf8('altay-link'))));
  const parts: Bytes[] = [
    integer(Uint8Array.of(5)),
    algorithm,
    name,
    sequence(utcTime('200101000000Z'), generalizedTime('99991231235959Z')),
    name,
    spkiOf(shown),
  ];
  if (version === 3) parts.unshift(tagged(0, integer(Uint8Array.of(2))));
  return await signed(sequence(...parts), signer);
}

Deno.test('a link credential is a certificate of its own key', async () => {
  const { cert, key } = await createLinkCredential();
  const certificate = new X509Certificate(cert);
  assert(certificate.verify(certificate.publicKey));
  assertEquals(certificate.subject, 'CN=altay-link');
  assertFalse(certificate.ca);
  assertEquals(pinOfPrivateKey(key), pinOfCertificate(cert));
  assertEquals(new Date(certificate.validTo).getUTCFullYear(), 9999);
  const spki = certificate.publicKey.export({ type: 'spki', format: 'der' });
  assertEquals(
    pinOf(certificate.publicKey),
    createHash('sha256').update(spki).digest('base64'),
  );
});

Deno.test('every credential is new', async () => {
  const [a, b] = [await createLinkCredential(), await createLinkCredential()];
  assertNotEquals(pinOfCertificate(a.cert), pinOfCertificate(b.cert));
});

Deno.test('peerPin gives the pin of an honest certificate', async () => {
  const { cert } = await createLinkCredential();
  assertEquals(peerPin(raw(cert)), pinOfCertificate(cert));
});

Deno.test('peerPin refuses a known key in a certificate somebody else made', async () => {
  const known = await createPrivateKeyPem();
  const victim = readPrivateKey(known)!;
  const thief = readPrivateKey(await createPrivateKeyPem())!;
  for (const version of [1, 3] as const) {
    const forged = await forge(victim, thief, version);
    // The hash of the key alone would let it pass.
    assertEquals(
      pinOfCertificate(pem('CERTIFICATE', forged)),
      pinOfPrivateKey(known),
    );
    assertEquals(peerPin(forged), null);
  }
  // The same maker with the right key: only version 3 counts.
  assert(peerPin(await forge(victim, victim, 3)));
  assertEquals(peerPin(await forge(victim, victim, 1)), null);
});

Deno.test('peerPin refuses what is not one certificate', async () => {
  const good = raw((await createLinkCredential()).cert);
  assertEquals(peerPin(undefined), null);
  assertEquals(peerPin(new Uint8Array()), null);
  assertEquals(peerPin(good.subarray(0, -1)), null);
  assertEquals(peerPin(Uint8Array.of(...good, 0)), null);
  const changed = good.slice();
  changed[changed.length - 1] ^= 1;
  assertEquals(peerPin(changed), null);
});

Deno.test('readPrivateKey takes only P-256 in PKCS#8', async () => {
  assert(readPrivateKey(await createPrivateKeyPem()));
  const pkcs8 = { type: 'pkcs8', format: 'pem' } as const;
  const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey;
  const p256 = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  const ed = generateKeyPairSync('ed25519').privateKey;
  for (
    const text of [
      '',
      'text',
      '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n',
      String(p384.export(pkcs8)),
      String(ed.export(pkcs8)),
      String(p256.export({ type: 'sec1', format: 'pem' })),
    ]
  ) {
    assertEquals(readPrivateKey(text), null);
    assertEquals(pinOfPrivateKey(text), null);
  }
});

Deno.test('samePin and isPin', () => {
  const pin = Buffer.alloc(32, 1).toString('base64');
  assert(isPin(pin));
  assert(samePin(pin, pin));
  assertFalse(samePin(pin, Buffer.alloc(32, 2).toString('base64')));
  assertFalse(samePin(pin, ''));
  for (const value of ['', pin.slice(1), pin + '\n', null, 'A'.repeat(44)]) {
    assertFalse(isPin(value));
  }
});

Deno.test('pem has lines of 64 characters', () => {
  assertEquals(
    pem('X', new Uint8Array(49)),
    `-----BEGIN X-----\n${'A'.repeat(64)}\nAA==\n-----END X-----\n`,
  );
});

Deno.test('derSignature splits r and s', () => {
  assertEquals(
    derSignature(Uint8Array.of(0, 1, 0x80, 0)),
    Uint8Array.of(0x30, 8, 2, 1, 1, 2, 3, 0, 0x80, 0),
  );
});
