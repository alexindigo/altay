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
import { signData } from '#altay/net/signed-data.ts';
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
  const [version, , encapsulated, certificates, signers] = inside(
    inside(wrapped.content)[0].content,
  );
  assertEquals([...version.content], [1]);
  const [, held] = inside(encapsulated.content);
  const [signer] = inside(signers.content);
  const [, name, , attributes, algorithm, signature] = inside(signer.content);
  return {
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
const pairs = {
  'P-256': () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }),
  'P-384': () => generateKeyPairSync('ec', { namedCurve: 'secp384r1' }),
  RSA: () => generateKeyPairSync('rsa', { modulusLength: 2048 }),
};

for (const [kind, make] of Object.entries(pairs)) {
  Deno.test(`a signature with a key of the kind ${kind}`, async () => {
    const { publicKey, privateKey } = make();
    const spki = publicKey.export({ type: 'spki', format: 'der' });
    const credential = await chainFor(
      spki,
      privateKey.export(pkcs8).toString(),
    );
    const found = read(signData(content, credential, NOW));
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
    const digest = createHash('sha256').update(content).digest();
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
      verify('sha256', setOf(...found.attributes), publicKey, found.signature),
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
  assertThrows(() => signData(content, credential, NOW), TypeError);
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
