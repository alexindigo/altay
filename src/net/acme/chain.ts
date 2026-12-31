// The request for a certificate, and what comes back.
import { X509Certificate } from 'node:crypto';
import {
  isKeyOf,
  pinOf,
  readPrivateKey,
  signed,
  spkiOf,
} from '../certificate.ts';
import {
  type Bytes,
  integer,
  octets,
  oid,
  sequence,
  set,
  tagged,
  tlv,
} from '../der.ts';
import { AcmeProblem } from './wire.ts';

const MAX_CERTIFICATES = 5;

/** A PKCS#10 request (RFC 2986) for one DNS name. */
export async function createRequest(
  name: string,
  keyPem: string,
): Promise<Bytes> {
  const key = readPrivateKey(keyPem);
  if (!key) throw new AcmeProblem('badCSR');
  const names = sequence(
    oid('2.5.29.17'),
    octets(sequence(tlv(0x82, new TextEncoder().encode(name)))),
  );
  const extensions = sequence(
    oid('1.2.840.113549.1.9.14'),
    set(sequence(names)),
  );
  const content = sequence(
    integer(Uint8Array.of(0)),
    sequence(), // No subject: the name is in the extension.
    spkiOf(key),
    tagged(0, extensions),
  );
  return await signed(content, key);
}

/** The certificates of a PEM text, which may hold nothing else. */
export function readChain(text: string): X509Certificate[] {
  const block =
    /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----/g;
  const blocks = text.match(block) ?? [];
  if (
    !blocks.length || blocks.length > MAX_CERTIFICATES ||
    text.replace(block, '').trim()
  ) throw new AcmeProblem('invalidChain');
  try {
    return blocks.map((pem) => new X509Certificate(pem));
  } catch {
    throw new AcmeProblem('invalidChain');
  }
}

/** The time in which the whole chain is valid. */
export function lifetime(chain: string): { from: number; to: number } {
  const certificates = readChain(chain);
  return {
    from: Math.max(...certificates.map((one) => Date.parse(one.validFrom))),
    to: Math.min(...certificates.map((one) => Date.parse(one.validTo))),
  };
}

export const chainPin = (chain: string) => pinOf(readChain(chain)[0].publicKey);

export type ChainProblem =
  | 'unreadable'
  | 'other-key'
  | 'other-name'
  /** A certificate that is not signed by the next one. */
  | 'not-linked'
  | 'not-yet-valid'
  | 'expired';

/** Why a server with this name and key cannot use the chain now, or `null` when it can. */
export function chainProblem(
  chain: string,
  name: string,
  keyPem: string,
  now: number,
): ChainProblem | null {
  let certificates: X509Certificate[];
  try {
    certificates = readChain(chain);
  } catch {
    return 'unreadable';
  }
  const [own] = certificates;
  if (!isKeyOf(own, keyPem)) return 'other-key';
  if (own.checkHost(name) === undefined) return 'other-name';
  if (!certificates.every((one, i) => isIssuedBy(one, certificates[i + 1]))) {
    return 'not-linked';
  }
  const { from, to } = lifetime(chain);
  if (now < from) return 'not-yet-valid';
  return now < to ? null : 'expired';
}

/** Nobody can say that of the last one, which has no issuer beside it. */
function isIssuedBy(one: X509Certificate, issuer?: X509Certificate): boolean {
  if (issuer === undefined) return true;
  try {
    return issuer.ca && one.checkIssued(issuer) && one.verify(issuer.publicKey);
  } catch {
    return false; // A kind of key that nobody here can check.
  }
}

/** Throws `invalidChain` unless a server with this name and key can use the chain now. */
export function checkChain(
  ...what: Parameters<typeof chainProblem>
): void {
  if (chainProblem(...what) !== null) throw new AcmeProblem('invalidChain');
}

/**
 * Does somebody whom this system knows vouch for a chain that `checkChain` accepts? `roots` are PEM certificates.
 * `checkChain` does not ask that: whoever has the key can sign a certificate for any name.
 */
export function leadsTo(
  chain: string,
  roots: readonly string[],
  now: number,
): boolean {
  const known = roots.flatMap((pem) => {
    try {
      const root = new X509Certificate(pem);
      return Date.parse(root.validTo) > now ? [root] : [];
    } catch {
      return []; // One that cannot be read vouches for nobody. The others still do.
    }
  });
  return readChain(chain).some((one) =>
    known.some((root) =>
      one.fingerprint256 === root.fingerprint256 ||
      root.ca && one.checkIssued(root) && one.verify(root.publicKey)
    )
  );
}
