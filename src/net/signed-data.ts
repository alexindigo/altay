// Something together with its signature and the certificates for it: SignedData of CMS (RFC 5652). A phone shows who made
// a profile that comes like this.
import {
  createHash,
  createPrivateKey,
  type KeyObject,
  sign,
  type X509Certificate,
} from 'node:crypto';
import { readChain } from './acme/chain.ts';
import type { Credential } from './certificate.ts';
import {
  type Bytes,
  inOrder,
  integer,
  NULL,
  octets,
  oid,
  readElements,
  sequence,
  setOf,
  tagged,
  timeOf,
} from './der.ts';

const DATA = oid('1.2.840.113549.1.7.1');
const SIGNED_DATA = oid('1.2.840.113549.1.7.2');
const CONTENT_TYPE = oid('1.2.840.113549.1.9.3');
const MESSAGE_DIGEST = oid('1.2.840.113549.1.9.4');
const SIGNING_TIME = oid('1.2.840.113549.1.9.5');
const SHA256 = sequence(oid('2.16.840.1.101.3.4.2.1'));
const VERSION_1 = integer(Uint8Array.of(1));

/** How the signature is made. Certificates for the web have keys of these two kinds. */
function algorithmOf({ asymmetricKeyType }: KeyObject): Bytes {
  switch (asymmetricKeyType) {
    case 'ec':
      return sequence(oid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
    case 'rsa':
      return sequence(oid('1.2.840.113549.1.1.1'), NULL); // rsaEncryption
    default:
      throw new TypeError('a key that cannot sign this');
  }
}

/** Its issuer and its number, exactly as the certificate has them: that is how a signature names it. */
function nameOf(certificate: X509Certificate): Bytes {
  const [whole] = readElements(certificate.raw) ?? [];
  const [content] = readElements(whole?.content ?? new Uint8Array()) ?? [];
  const fields = readElements(content?.content ?? new Uint8Array()) ?? [];
  // The version comes first, unless it is the oldest one.
  const [number, , issuer] = fields[0]?.tag === 0xa0 ? fields.slice(1) : fields;
  if (number?.tag !== 0x02 || issuer?.tag !== 0x30) {
    throw new TypeError('a certificate that cannot be read');
  }
  return sequence(issuer.raw, number.raw);
}

/** By its own key. The name alone is not enough: after a change of its key, an authority can sign for itself. */
const isRoot = (certificate: X509Certificate) =>
  certificate.checkIssued(certificate) &&
  certificate.verify(certificate.publicKey);

/** Whoever checks it has the root already, or does not trust it because of this. */
function withoutRoot([own, ...others]: X509Certificate[]): Uint8Array[] {
  return [own, ...others.filter((one) => !isRoot(one))].map(({ raw }) => raw);
}

/** `content` is inside. Throws when the certificate and its key cannot sign. */
export function signData(
  content: Uint8Array,
  { cert, key }: Credential,
  now: number,
): Bytes {
  const chain = readChain(cert);
  const privateKey = createPrivateKey(key);
  const attribute = (type: Bytes, value: Bytes) => sequence(type, setOf(value));
  const attributes = inOrder([
    attribute(CONTENT_TYPE, DATA),
    attribute(SIGNING_TIME, timeOf(now)),
    attribute(
      MESSAGE_DIGEST,
      octets(createHash('sha256').update(content).digest()),
    ),
  ]);
  // Signed as a set, and sent as a field of the signature (5.4 there).
  const signature = sign('sha256', setOf(...attributes), privateKey);
  const signer = sequence(
    VERSION_1,
    nameOf(chain[0]),
    SHA256,
    tagged(0, ...attributes),
    algorithmOf(privateKey),
    octets(signature),
  );
  const signedData = sequence(
    VERSION_1,
    setOf(SHA256),
    sequence(DATA, tagged(0, octets(content))),
    tagged(0, ...inOrder(withoutRoot(chain))),
    setOf(signer),
  );
  return sequence(SIGNED_DATA, tagged(0, signedData));
}
