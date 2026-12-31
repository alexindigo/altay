// Link certificates: each node signs its own, and the peer knows the hash of its public key. See section 8.1.
import { Buffer } from 'node:buffer';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  timingSafeEqual,
  X509Certificate,
} from 'node:crypto';
import {
  bits,
  type Bytes,
  concat,
  generalizedTime,
  integer,
  octets,
  oid,
  readElement,
  sequence,
  set,
  tagged,
  utcTime,
  utf8,
} from './der.ts';

/** PEM texts, as `node:tls` takes them. */
export type Credential = { cert: string; key: string };

const P256 = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SHA256 = { name: 'ECDSA', hash: 'SHA-256' } as const;
const ecdsaWithSha256 = sequence(oid('1.2.840.10045.4.3.2'));

export function pem(label: string, der: Uint8Array): string {
  const text = Buffer.from(der).toString('base64').replace(/.{1,64}/g, '$&\n');
  return `-----BEGIN ${label}-----\n${text}-----END ${label}-----\n`;
}

/** Base64 SHA-256 of a public key in its SPKI form. */
export function pinOf(key: KeyObject): string {
  const spki = key.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(spki).digest('base64');
}

export function samePin(a: string, b: string): boolean {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
}

const isP256 = (key: KeyObject) =>
  key.asymmetricKeyType === 'ec' &&
  key.asymmetricKeyDetails?.namedCurve === 'prime256v1';

/** A P-256 private key in PKCS#8 PEM, or `null` for anything else. */
export function readPrivateKey(text: string): KeyObject | null {
  if (!/^-----BEGIN PRIVATE KEY-----\r?\n/.test(text)) return null;
  try {
    const key = createPrivateKey(text);
    return isP256(key) ? key : null;
  } catch {
    return null;
  }
}

/** Do the two belong together? Unlike `readPrivateKey` for every kind and form of key that HTTPS takes. */
export function isKeyOf(certificate: X509Certificate, key: string): boolean {
  try {
    return certificate.checkPrivateKey(createPrivateKey(key));
  } catch {
    return false;
  }
}

/** The pin of the public key that belongs to a private key. */
export function pinOfPrivateKey(text: string): string | null {
  const key = readPrivateKey(text);
  return key && pinOf(createPublicKey(key));
}

export async function createPrivateKeyPem(): Promise<string> {
  const pair = await crypto.subtle.generateKey(P256, true, ['sign', 'verify']);
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  return pem('PRIVATE KEY', new Uint8Array(pkcs8));
}

/** WebCrypto gives r and s side by side; certificates want a sequence. */
export function derSignature(raw: Uint8Array): Bytes {
  const half = raw.length / 2;
  return sequence(integer(raw.subarray(0, half)), integer(raw.subarray(half)));
}

/** `content`, its algorithm and its signature: the frame of certificates and requests. */
export async function signed(
  content: Bytes,
  privateKey: KeyObject,
): Promise<Bytes> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(privateKey.export({ type: 'pkcs8', format: 'der' })),
    P256,
    false,
    ['sign'],
  );
  const raw = new Uint8Array(await crypto.subtle.sign(SHA256, key, content));
  return sequence(content, ecdsaWithSha256, bits(derSignature(raw)));
}

export const spkiOf = (key: KeyObject) =>
  Uint8Array.from(
    createPublicKey(key).export({ type: 'spki', format: 'der' }),
  );

/** A certificate for the link that never ends: the pin decides, not a date. */
export async function createLinkCredential(): Promise<Credential> {
  const text = await createPrivateKeyPem();
  const key = readPrivateKey(text)!;
  const name = sequence(set(sequence(oid('2.5.4.3'), utf8('altay-link'))));
  const notCa = sequence(
    oid('2.5.29.19'),
    octets(sequence()),
  );
  const content = sequence(
    tagged(0, integer(Uint8Array.of(2))),
    integer(
      concat(Uint8Array.of(1), crypto.getRandomValues(new Uint8Array(15))),
    ),
    ecdsaWithSha256,
    name,
    sequence(utcTime('200101000000Z'), generalizedTime('99991231235959Z')),
    name,
    spkiOf(key),
    tagged(3, sequence(notCa)),
  );
  return {
    cert: pem('CERTIFICATE', await signed(content, key)),
    key: text,
  };
}

/** The pin of a node's own certificate. */
export const pinOfCertificate = (cert: string) =>
  pinOf(new X509Certificate(cert).publicKey);

function isVersion3(der: Uint8Array): boolean {
  const certificate = readElement(der);
  if (certificate?.tag !== 0x30 || certificate.end !== der.length) return false;
  const content = readElement(certificate.content);
  if (content?.tag !== 0x30) return false;
  const version = readElement(content.content);
  return version?.tag === 0xa0 && version.content.length === 3 &&
    version.content.every((byte, i) => byte === [0x02, 0x01, 0x02][i]);
}

/**
 * The pin of a peer's certificate, or `null` when it cannot be a link certificate.
 *
 * TLS has checked that the peer owns the key. Deno makes exceptions there for certificates that it cannot
 * read. So the pin does not rely on that alone: the certificate must also be signed by the key it shows,
 * and nobody but the owner of a known key can make such a certificate.
 */
export function peerPin(der: Uint8Array | undefined): string | null {
  if (!der?.length || !isVersion3(der)) return null;
  try {
    const certificate = new X509Certificate(der);
    const key = certificate.publicKey;
    return isP256(key) && certificate.verify(key) ? pinOf(key) : null;
  } catch {
    return null;
  }
}
