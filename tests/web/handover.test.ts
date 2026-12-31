import { assertEquals } from '@std/assert';
import {
  davx5Address,
  isOnlyHere,
  signatureSeen,
  whereAmI,
} from '../../web/src/client/handover.ts';

const SAFARI = 'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2';

Deno.test('the page knows on which phone it is', () => {
  const mac = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${SAFARI}`;
  for (
    const [userAgent, maxTouchPoints, here] of [
      [`Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) ${SAFARI}`, 5],
      // An iPad pretends to be a Mac.
      [mac, 5],
    ].map((one) => [...one, 'iphone'] as [string, number, string]).concat([
      [mac, 0, 'other'],
      [
        'Mozilla/5.0 (Linux; Android 10; K) Chrome/156.0.0.0 Mobile',
        5,
        'android',
      ],
      // A laptop with a touch screen.
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/140.0', 10, 'other'],
      ['Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0', 0, 'other'],
    ])
  ) assertEquals(whereAmI({ userAgent, maxTouchPoints }), here, userAgent);
});

Deno.test('what iOS shows about the signature, as far as Home knows', () => {
  const seen = (signed: boolean, verifiedUntil: number | null, now = 10) =>
    signatureSeen({ signed, verifiedUntil }, now);
  assertEquals(seen(true, 11), 'verified');
  // The certificate ends while the page is open.
  assertEquals(seen(true, 11, 11), 'not-verified');
  assertEquals(seen(true, null), 'not-verified');
  assertEquals(seen(false, null), 'not-signed');
});

Deno.test('some addresses lead every phone to itself', () => {
  const hosts = (addresses: string[]) =>
    addresses.map((one) => isOnlyHere(new URL(one).hostname));
  const only = [
    'http://localhost:8080',
    'http://altay.localhost',
    'http://localhost.',
    'http://127.0.0.1',
    'http://127.1.2.3:80',
    'http://0.0.0.0:8080',
    'http://[::1]:8080',
    'http://[::ffff:127.0.0.1]',
  ];
  assertEquals(hosts(only), only.map(() => true));
  const others = [
    'http://altay.home',
    'https://sync.vale.example:8443',
    'http://192.168.1.5:8080',
    'http://[fd00::1]',
    'http://127.0.0.1.example.org',
    'http://localhost.example.org',
  ];
  assertEquals(hosts(others), others.map(() => false));
});

Deno.test('the address for DAVx5 has everything that it fills in', () => {
  const server = 'https://sync.vale.example/';
  const password = 'walnut-candle-oyster-velvet';
  assertEquals(
    davx5Address({ server, username: 'jun', password }),
    'davx5://jun:walnut-candle-oyster-velvet@sync.vale.example/',
  );
  assertEquals(
    davx5Address({
      server: 'https://sync.vale.example:8443/',
      username: 'j\u00fcn/#?',
      password: 'maple-tunnel-oyster-brisk',
    }),
    'davx5://j%C3%BCn%2F%23%3F:maple-tunnel-oyster-brisk@sync.vale.example:8443/',
  );
});
