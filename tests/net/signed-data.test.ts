// What `signData` writes, read back by the rules of RFC 5652. `pages.browser.ts` has OpenSSL check a whole profile.
import { assert, assertEquals, assertThrows } from '@std/assert';
import {
  createHash,
  generateKeyPairSync,
  verify,
  X509Certificate,
} from 'node:crypto';
import {
  createPrivateKeyPem,
  type Credential,
  readPrivateKey,
  spkiOf,
} from '#altay/net/certificate.ts';
import { oid, readElements, setOf, timeOf } from '#altay/net/der.ts';
import { signData, UnknownKeyKind } from '#altay/net/signed-data.ts';
import { createAuthority, DAY, issue } from './acme/fake-ca.ts';

const NOW = Date.now();
const NAME = 'sync.vale.example';
const span = { from: NOW - DAY, to: NOW + DAY };
const content = new TextEncoder().encode('<plist>Zo\u00eb</plist>\n');
const authority = await createAuthority();

const inside = (bytes: Uint8Array) => readElements(bytes)!;

function read(der: Uint8Array) {
  const [whole] = inside(der);
  const [type, wrapped] = inside(whole.content);
  assertEquals(type.raw, oid('1.2.840.113549.1.7.2'));
  const [version, digests, encapsulated, certificates, signers] = inside(
    inside(wrapped.content)[0].content,
  );
  assertEquals([...version.content], [1]);
  const [, held] = inside(encapsulated.content);
  const [signer] = inside(signers.content);
  const [, name, digest, attributes, algorithm, signature] = inside(
    signer.content,
  );
  return {
    /** Before the content, and beside the signature. */
    digests: [inside(digests.content)[0], digest].map(({ content }) =>
      inside(content)[0].raw
    ),
    content: inside(held.content)[0].content,
    certificates: inside(certificates.content).map(({ raw }) =>
      new X509Certificate(raw)
    ),
    name: inside(name.content),
    attributes: inside(attributes.content).map(({ raw }) => raw),
    algorithm: inside(algorithm.content)[0].raw,
    signature: signature.content,
  };
}

/** The certificate of a key that somebody else made, with another authority between it and the root. */
async function chainFor(
  publicKey: Uint8Array,
  key: string,
): Promise<Credential> {
  const middleKey = await createPrivateKeyPem();
  const middle = await issue({
    subject: 'middle',
    issuer: 'fake root',
    issuerKey: authority.key,
    spki: spkiOf(readPrivateKey(middleKey)!),
    ca: true,
    ...span,
  });
  const own = await issue({
    subject: NAME,
    dns: NAME,
    issuer: 'middle',
    issuerKey: middleKey,
    spki: publicKey,
    ...span,
  });
  return { cert: own + middle + authority.root, key };
}

const pkcs8 = { type: 'pkcs8', format: 'pem' } as const;
const sec1 = { type: 'sec1', format: 'pem' } as const;
const pkcs1 = { type: 'pkcs1', format: 'pem' } as const;
const EC = '1.2.840.10045.4.3.';
const SHA = '2.16.840.1.101.3.4.2.';
const RSA = '1.2.840.113549.1.1.1';
const kinds = [
  ['prime256v1', pkcs8, 'sha256', `${SHA}1`, `${EC}2`],
  ['prime256v1', sec1, 'sha256', `${SHA}1`, `${EC}2`],
  ['secp384r1', pkcs8, 'sha384', `${SHA}2`, `${EC}3`],
  ['secp384r1', sec1, 'sha384', `${SHA}2`, `${EC}3`],
  ['secp521r1', sec1, 'sha512', `${SHA}3`, `${EC}4`],
  [2048, pkcs8, 'sha256', `${SHA}1`, RSA],
  [3072, pkcs1, 'sha256', `${SHA}1`, RSA],
] as const;

for (const [kind, form, hash, digestName, signatureName] of kinds) {
  Deno.test(`a signature with a key of the kind ${kind}, as ${form.type}`, async () => {
    const { publicKey, privateKey } = typeof kind === 'number'
      ? generateKeyPairSync('rsa', { modulusLength: kind })
      : generateKeyPairSync('ec', { namedCurve: kind });
    const spki = publicKey.export({ type: 'spki', format: 'der' });
    // deno-lint-ignore no-explicit-any
    const key = String(privateKey.export(form as any));
    const credential = await chainFor(spki, key);
    const found = read(signData(content, credential, NOW));
    assertEquals(found.digests, [oid(digestName), oid(digestName)]);
    assertEquals(found.algorithm, oid(signatureName));
    assertEquals(new Uint8Array(found.content), content);
    // Everybody who trusts the root has it.
    assertEquals(
      found.certificates.map(({ subject }) => subject).sort(),
      ['CN=middle', `CN=${NAME}`].sort(),
    );
    const own = found.certificates.find(({ subject }) =>
      subject !== 'CN=middle'
    )!;
    const [issuer, number] = found.name;
    assert(new TextDecoder().decode(issuer.content).includes('middle'));
    assertEquals(
      BigInt(`0x${number.content.toHex()}`),
      BigInt(`0x${own.serialNumber}`),
    );
    const digest = createHash(hash).update(content).digest();
    const values = found.attributes.map((one) =>
      inside(inside(one)[0].content)
    );
    const valueOf = (type: string) =>
      inside(
        values.find(([one]) => one.raw.toHex() === oid(type).toHex())![1]
          .content,
      )[0];
    assertEquals(
      valueOf('1.2.840.113549.1.9.4').content.toHex(),
      digest.toString('hex'),
    );
    assertEquals(valueOf('1.2.840.113549.1.9.5').raw, timeOf(NOW));
    assert(
      verify(hash, setOf(...found.attributes), publicKey, found.signature),
    );
    // Any other content has another digest, so nothing else can be put in its place.
    assertEquals(found.attributes.length, 3);
  });
}

Deno.test('a key that no phone knows signs nothing', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const credential = await chainFor(
    publicKey.export({ type: 'spki', format: 'der' }),
    privateKey.export(pkcs8).toString(),
  );
  assertThrows(() => signData(content, credential, NOW), UnknownKeyKind);
  assertThrows(() => signData(content, { ...credential, cert: '' }, NOW));
  assertThrows(() => signData(content, { ...credential, key: '' }, NOW));
});

Deno.test('an authority that names itself is sent when another key has signed it', async () => {
  // As after the change of a key: the same name, signed with the one before.
  const own = await createPrivateKeyPem();
  const next = await createPrivateKeyPem();
  const authorityOf = (signer: string, key: string) =>
    issue({
      subject: 'same',
      issuer: 'same',
      issuerKey: signer,
      spki: spkiOf(readPrivateKey(key)!),
      ca: true,
      ...span,
    });
  const root = await authorityOf(authority.key, authority.key);
  const middle = await authorityOf(authority.key, next);
  const leaf = await issue({
    subject: NAME,
    dns: NAME,
    issuer: 'same',
    issuerKey: next,
    spki: spkiOf(readPrivateKey(own)!),
    ...span,
  });
  const credential = { cert: leaf + middle + root, key: own };
  const { certificates } = read(signData(content, credential, NOW));
  const numbers = certificates.map(({ serialNumber }) => serialNumber).sort();
  assertEquals(
    numbers,
    [leaf, middle].map((one) => new X509Certificate(one).serialNumber).sort(),
  );
});
