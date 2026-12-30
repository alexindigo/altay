import { assertEquals, assertMatch, assertThrows } from '@std/assert';
import { PROTOCOL } from '#altay/net/link-calls.ts';
import { encodeBase64 } from '@std/encoding/base64';
import { LinkError } from '#altay/net/link-error.ts';
import {
  hashSecret,
  MAX_WRONG_TRIES,
  Pairing,
  requireProtocol,
  SECRET_LIFETIME,
} from '#altay/net/pairing.ts';
import {
  decodePairingCode,
  encodePairingCode,
  linkOrigin,
} from '#altay/net/pairing-code.ts';
import { FACADE, HOME, MemoryPairingStore } from './link-fixture.ts';

const PIN = encodeBase64(new Uint8Array(32).fill(1));
const OTHER = encodeBase64(new Uint8Array(32).fill(2));
const WRONG = 'a'.repeat(32);

function setup() {
  const clock = { now: 1_000_000 };
  const store = new MemoryPairingStore();
  const pairing = new Pairing(store, FACADE, () => clock.now);
  const secret = pairing.createSecret();
  const enroll = (
    given = secret,
    pin = PIN,
    node = HOME,
    protocols = [PROTOCOL],
  ) => pairing.enroll(pin, { secret: given, node, protocols });
  return { clock, store, pairing, secret, enroll };
}

function code(work: () => unknown): string {
  return assertThrows(work, LinkError).code;
}

Deno.test('the secret has 20 bytes and only its hash is stored', () => {
  const { store, secret } = setup();
  assertMatch(secret, /^[a-z2-7]{32}$/);
  assertEquals(store.state.secret?.hash, hashSecret(secret));
  assertEquals(JSON.stringify(store.state).includes(secret), false);
});

Deno.test('the right secret pairs with the key of the connection', () => {
  const { pairing, enroll } = setup();
  assertEquals(enroll(), { node: FACADE, protocol: PROTOCOL });
  assertEquals(pairing.peer(), { pin: PIN, node: HOME });
  assertEquals([pairing.isPeer(PIN), pairing.isPeer(OTHER)], [true, false]);
});

Deno.test('the secret ends after exactly 15 minutes', () => {
  const early = setup();
  early.clock.now += SECRET_LIFETIME - 1;
  early.enroll();
  const late = setup();
  late.clock.now += SECRET_LIFETIME;
  assertEquals(code(() => late.enroll()), 'bad_secret');
  assertEquals(late.pairing.peer(), null);
});

Deno.test('ten wrong tries end the secret, nine do not', () => {
  const nine = setup();
  for (let i = 0; i < MAX_WRONG_TRIES - 1; i++) {
    assertEquals(code(() => nine.enroll(WRONG)), 'bad_secret');
  }
  nine.enroll();
  const ten = setup();
  for (let i = 0; i < MAX_WRONG_TRIES; i++) {
    // Tries of different clients count together.
    assertEquals(
      code(() => ten.enroll(WRONG, i % 2 ? PIN : OTHER)),
      'bad_secret',
    );
  }
  assertEquals(code(() => ten.enroll()), 'bad_secret');
  assertEquals(ten.pairing.peer(), null);
});

Deno.test('wrong tries still count after a restart', () => {
  const { store, clock, secret, enroll } = setup();
  for (let i = 0; i < MAX_WRONG_TRIES; i++) code(() => enroll(WRONG));
  const again = new Pairing(store, FACADE, () => clock.now);
  assertEquals(
    code(() =>
      again.enroll(PIN, { secret, node: HOME, protocols: [PROTOCOL] })
    ),
    'bad_secret',
  );
});

Deno.test('a new secret ends the one before and its count', () => {
  const { pairing, secret, enroll } = setup();
  for (let i = 0; i < MAX_WRONG_TRIES; i++) code(() => enroll(WRONG));
  const next = pairing.createSecret();
  assertEquals(code(() => enroll(secret)), 'bad_secret');
  enroll(next);
});

Deno.test('the same call gives the same answer until hello', () => {
  const { clock, pairing, enroll } = setup();
  const first = enroll();
  clock.now += SECRET_LIFETIME * 2;
  assertEquals(enroll(), first);
  assertEquals(code(() => enroll(WRONG)), 'bad_secret');
  assertEquals(
    code(() => enroll(undefined, PIN, 'x'.repeat(26))),
    'paired',
  );
  assertEquals(code(() => enroll(undefined, OTHER)), 'paired');
  pairing.finish();
  assertEquals(code(() => enroll()), 'paired');
  assertEquals(pairing.peer(), { pin: PIN, node: HOME });
});

Deno.test('hello without a pairing leaves the secret alone', () => {
  const { pairing, enroll } = setup();
  pairing.finish();
  enroll();
});

Deno.test('a client of another version does not use up the secret', () => {
  const { pairing, enroll } = setup();
  assertEquals(
    code(() => enroll(undefined, PIN, HOME, [PROTOCOL + 1])),
    'version_unsupported',
  );
  assertEquals(pairing.peer(), null);
  enroll(undefined, PIN, HOME, [PROTOCOL + 1, PROTOCOL]);
});

Deno.test('a paired Facade makes no new secret until it is unpaired', () => {
  const { pairing, enroll } = setup();
  enroll();
  assertEquals(code(() => pairing.createSecret()), 'paired');
  pairing.unpair();
  assertEquals(pairing.peer(), null);
  assertEquals(code(() => enroll()), 'bad_secret');
  enroll(pairing.createSecret(), OTHER);
});

Deno.test('a new Home is told once', () => {
  const store = new MemoryPairingStore();
  let paired = 0;
  const pairing = new Pairing(store, FACADE, Date.now, () => paired++);
  const secret = pairing.createSecret();
  const request = { secret, node: HOME, protocols: [PROTOCOL] };
  assertThrows(() => pairing.enroll(PIN, { ...request, secret: WRONG }));
  assertEquals(paired, 0);
  // The answer was lost: the same call again.
  for (let i = 0; i < 2; i++) pairing.enroll(PIN, request);
  assertEquals(paired, 1);
});

Deno.test('requireProtocol', () => {
  requireProtocol([9, PROTOCOL]);
  assertEquals(code(() => requireProtocol([])), 'version_unsupported');
});

Deno.test('a pairing code survives copying with line breaks', () => {
  const value = {
    name: 'facade.example',
    port: 8443,
    pin: PIN,
    secret: WRONG,
  };
  const text = encodePairingCode(value);
  assertEquals(JSON.parse(atob(text)), {
    url: 'https://facade.example:8443',
    pin: PIN,
    secret: WRONG,
  });
  assertEquals(
    decodePairingCode(` ${text.slice(0, 40)}\r\n ${text.slice(40)}\n`),
    value,
  );
});

Deno.test('a pairing code that is not exact is refused', () => {
  const good = { url: 'https://f.example', pin: PIN, secret: WRONG };
  for (
    const change of [
      { url: 'http://f.example' },
      { url: 'https://f.example/path' },
      { pin: 'x' },
      { secret: WRONG + 'a' },
      { secret: null },
    ]
  ) {
    assertEquals(
      decodePairingCode(btoa(JSON.stringify({ ...good, ...change }))),
      null,
    );
  }
  for (const text of ['', '%', btoa('null'), btoa('{')]) {
    assertEquals(decodePairingCode(text), null);
  }
});

Deno.test('linkOrigin takes only a plain https address', () => {
  assertEquals(linkOrigin('https://f.example/'), 'https://f.example');
  assertEquals(linkOrigin('https://[::1]:8443'), 'https://[::1]:8443');
  for (
    const text of [
      'http://f.example',
      'https://u:p@f.example',
      'https://f.example/?a',
      'https://f.example/#a',
      'f.example',
      null,
    ]
  ) assertEquals(linkOrigin(text), null);
});
