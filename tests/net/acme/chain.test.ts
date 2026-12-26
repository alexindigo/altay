import { assertEquals, assertRejects, assertThrows } from '@std/assert';
import {
  chainPin,
  checkChain,
  createRequest,
  lifetime,
  readChain,
} from '#altay/net/acme/chain.ts';
import { AcmeProblem } from '#altay/net/acme/wire.ts';
import {
  createPrivateKeyPem,
  pinOfPrivateKey,
} from '#altay/net/certificate.ts';
import { homeCredential } from '#altay/net/home-certificate.ts';
import { createAuthority, DAY, readRequest } from './fake-ca.ts';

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
