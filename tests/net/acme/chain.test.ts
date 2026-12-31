import { assertEquals, assertRejects, assertThrows } from '@std/assert';
import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import {
  chainPin,
  chainProblem,
  checkChain,
  createRequest,
  leadsTo,
  lifetime,
  readChain,
} from '#altay/net/acme/chain.ts';
import { AcmeProblem } from '#altay/net/acme/wire.ts';
import {
  createPrivateKeyPem,
  pinOfPrivateKey,
  readPrivateKey,
  spkiOf,
} from '#altay/net/certificate.ts';
import { homeCredential } from '#altay/net/home-certificate.ts';
import { createAuthority, DAY, issue, readRequest } from './fake-ca.ts';

const NAME = 'dav.example.org';
const NOW = Date.UTC(2026, 0, 1);

async function setup() {
  const authority = await createAuthority(NOW);
  const { cert, key } = await authority.server({ dns: NAME });
  return { authority, key, cert, chain: cert + authority.root };
}

function invalid(work: () => unknown) {
  assertEquals(assertThrows(work, AcmeProblem).code, 'invalidChain');
}

Deno.test('a request names one server and is signed with its key', async () => {
  const key = await createPrivateKeyPem();
  const { name, spki } = readRequest(await createRequest(NAME, key));
  assertEquals(name, NAME);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', spki));
  assertEquals(btoa(String.fromCharCode(...hash)), pinOfPrivateKey(key));
  await assertRejects(() => createRequest(NAME, 'x'), AcmeProblem);
});

Deno.test('checkChain takes the right chain', async () => {
  const { chain, cert, key } = await setup();
  checkChain(chain, NAME, key, NOW);
  checkChain(cert, NAME, key, NOW);
  assertEquals(chainPin(chain), pinOfPrivateKey(key));
  assertEquals(lifetime(chain), { from: NOW - DAY, to: NOW + 3650 * DAY });
});

Deno.test('checkChain refuses another key, name, time or issuer', async () => {
  const { chain, cert, key, authority } = await setup();
  const other = await createAuthority(NOW);
  const otherKey = await createPrivateKeyPem();
  invalid(() => checkChain(chain, NAME, otherKey, NOW));
  invalid(() => checkChain(chain, 'x.example.org', key, NOW));
  invalid(() => checkChain(chain, NAME, key, NOW + 3650 * DAY));
  invalid(() => checkChain(cert + other.root, NAME, key, NOW));
  invalid(() => checkChain(authority.root + cert, NAME, key, NOW));
});

Deno.test('chainProblem says what is wrong', async () => {
  const { chain, cert, key } = await setup();
  const other = await createAuthority(NOW);
  const end = NOW + 3650 * DAY;
  const cases = [
    [chain, NAME, key, NOW, null],
    ['', NAME, key, NOW, 'unreadable'],
    [chain, NAME, 'x', NOW, 'other-key'],
    [chain, NAME, await createPrivateKeyPem(), NOW, 'other-key'],
    [chain, 'x.example.org', key, NOW, 'other-name'],
    [cert + other.root, NAME, key, NOW, 'not-linked'],
    [cert + cert, NAME, key, NOW, 'not-linked'],
    [chain, NAME, key, NOW - 2 * DAY, 'not-yet-valid'],
    [chain, NAME, key, end - 1, null],
    [chain, NAME, key, end, 'expired'],
  ] as const;
  for (const [text, name, own, now, problem] of cases) {
    assertEquals(chainProblem(text, name, own, now), problem);
  }
});

Deno.test('a chain is good with every kind of key that people have, and only with its own', async () => {
  const { authority } = await setup();
  const pairs = [
    generateKeyPairSync('ec', { namedCurve: 'prime256v1' }),
    generateKeyPairSync('ec', { namedCurve: 'secp384r1' }),
    generateKeyPairSync('rsa', { modulusLength: 2048 }),
    generateKeyPairSync('rsa', { modulusLength: 2048 }),
  ];
  const keys = pairs.map(({ privateKey }) =>
    [
      privateKey.export({ type: 'pkcs8', format: 'pem' }),
      privateKey.asymmetricKeyType === 'rsa'
        ? privateKey.export({ type: 'pkcs1', format: 'pem' })
        : privateKey.export({ type: 'sec1', format: 'pem' }),
    ].map(String)
  );
  for (const [i, { publicKey }] of pairs.entries()) {
    const cert = await issue({
      subject: NAME,
      dns: NAME,
      issuer: 'fake root',
      issuerKey: authority.key,
      spki: publicKey.export({ type: 'spki', format: 'der' }),
      from: NOW - DAY,
      to: NOW + DAY,
    });
    for (const [j, forms] of keys.entries()) {
      for (const key of forms) {
        const problem = chainProblem(cert + authority.root, NAME, key, NOW);
        assertEquals(problem, i === j ? null : 'other-key');
      }
    }
  }
});

Deno.test('leadsTo wants the signature of a known authority, and not only its name', async () => {
  const { chain, cert, authority } = await setup();
  const other = await createAuthority(NOW); // It has the same name.
  for (const one of [cert, chain]) {
    assertEquals(leadsTo(one, [other.root, authority.root], NOW), true);
    assertEquals(leadsTo(one, ['unreadable', authority.root], NOW), true);
    assertEquals(leadsTo(one, [other.root], NOW), false);
    assertEquals(leadsTo(one, [], NOW), false);
  }
  assertEquals(leadsTo(cert, [authority.root], NOW + 3651 * DAY), false);
  // A server certificate vouches for nobody, whatever it has signed.
  const mine = await authority.server({ dns: NAME });
  const made = await issue({
    subject: 'x',
    issuer: 'server',
    issuerKey: mine.key,
    spki: spkiOf(readPrivateKey(mine.key)!),
    dns: NAME,
    from: NOW,
    to: NOW + DAY,
  });
  assertEquals(leadsTo(made, [mine.cert], NOW), false);
});

Deno.test("the system knows the authority of Let's Encrypt", () => {
  const names = rootCertificates.map((pem) => new X509Certificate(pem).subject);
  assertEquals(names.some((one) => one.includes('CN=ISRG Root X1')), true);
  assertEquals(leadsTo(rootCertificates[0], rootCertificates, 0), true);
});

/** Root, intermediate and leaf, which begin on different days. */
async function threeLevels(
  days: { leaf: number; middle: number },
  ca = true,
) {
  const [rootKey, middleKey, key] = [
    await createPrivateKeyPem(),
    await createPrivateKeyPem(),
    await createPrivateKeyPem(),
  ];
  const to = NOW + 90 * DAY;
  const spki = (pem: string) => spkiOf(readPrivateKey(pem)!);
  const leaf = await issue({
    subject: NAME,
    dns: NAME,
    spki: spki(key),
    issuer: 'middle',
    issuerKey: middleKey,
    from: NOW + days.leaf * DAY,
    to,
  });
  const middle = await issue({
    subject: 'middle',
    ca,
    spki: spki(middleKey),
    issuer: 'root',
    issuerKey: rootKey,
    from: NOW + days.middle * DAY,
    to: to + DAY,
  });
  return { key, chain: leaf + middle };
}

Deno.test('checkChain refuses a chain of which any part is not valid yet', async () => {
  for (const days of [{ leaf: 1, middle: -9 }, { leaf: -1, middle: 1 }]) {
    const { chain, key } = await threeLevels(days);
    invalid(() => checkChain(chain, NAME, key, NOW));
    invalid(() => checkChain(chain, NAME, key, NOW + DAY - 1));
    checkChain(chain, NAME, key, NOW + DAY);
  }
});

Deno.test('checkChain refuses an issuer that may not issue', async () => {
  const { chain, key } = await threeLevels({ leaf: -1, middle: -9 }, false);
  invalid(() => checkChain(chain, NAME, key, NOW));
});

Deno.test('lifetime is the time in which all parts are valid', async () => {
  for (
    const [days, from] of [
      [{ leaf: -1, middle: -9 }, -1],
      [{ leaf: -9, middle: -2 }, -2],
    ] as const
  ) {
    const { chain } = await threeLevels(days);
    assertEquals(lifetime(chain), {
      from: NOW + from * DAY,
      to: NOW + 90 * DAY,
    });
  }
});

Deno.test('readChain takes certificates and nothing else', async () => {
  const { chain, cert, key } = await setup();
  assertEquals(readChain(`\n${chain}\n`).length, 2);
  invalid(() => readChain(''));
  invalid(() => readChain(chain + key));
  invalid(() => readChain(chain + 'text'));
  invalid(() => readChain(cert.repeat(6)));
  invalid(() =>
    readChain('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----')
  );
});

Deno.test('Home uses a chain only with the key that belongs to it', async () => {
  const { chain, key } = await setup();
  const other = await createPrivateKeyPem();
  const keyPin = pinOfPrivateKey(key);
  assertEquals(homeCredential({ chain, keyPin }, [other, key]), {
    cert: chain,
    key,
  });
  assertEquals(homeCredential({ chain, keyPin }, [other]), null);
  // The Facade says one key, and the chain has another.
  const wrong = pinOfPrivateKey(other);
  assertEquals(homeCredential({ chain, keyPin: wrong }, [other, key]), null);
  assertEquals(homeCredential({ chain: null, keyPin: null }, [key]), null);
  assertEquals(homeCredential({ chain: 'x', keyPin }, [key]), null);
});
