import { assertEquals, assertThrows } from '@std/assert';
import {
  AddressRefused,
  cleanAddress,
  isPublicName,
  linkAddress,
  placeOf,
  urlOf,
} from '#altay/net/link-address.ts';

Deno.test('an address is an IP address or a name, and nothing else', () => {
  const good = {
    '203.0.113.7': '203.0.113.7',
    ' 203.0.113.7\n': '203.0.113.7',
    '2001:DB8:0::7': '2001:db8::7',
    '[2001:db8::7]': '2001:db8::7',
    'VPS.Example.com': 'vps.example.com',
    'vps.example.com.': 'vps.example.com',
    'm\u00fcller.example': 'xn--mller-kva.example',
    'vps-1': 'vps-1',
  };
  for (const [typed, address] of Object.entries(good)) {
    assertEquals(cleanAddress(typed), address);
  }
  for (
    const typed of [
      '',
      ' ',
      '.',
      '-x.example',
      'https://203.0.113.7',
      '203.0.113.7:8443',
      '[2001:db8::7]:8443',
      'vps.example.com:8443',
      'vps.example.com/',
      'user@vps.example.com',
      'two words',
      '203.0.113',
      '203.0.113.256',
      '0x7f.1',
      'fe80::1%eth0',
      `${'a'.repeat(64)}.example`,
      'a.'.repeat(130),
    ]
  ) assertEquals(cleanAddress(typed), null, typed);
});

Deno.test('address and port make a URL, and come back from it', () => {
  for (const address of ['203.0.113.7', '2001:db8::7', 'vps.example.com']) {
    for (const port of [443, 8443]) {
      assertEquals(placeOf(urlOf({ address, port })), { address, port });
    }
  }
  const url = urlOf({ address: '2001:db8::7', port: 8443 });
  assertEquals(url, 'https://[2001:db8::7]:8443');
});

Deno.test('the public name is refused in each form, and any other name is not', () => {
  const reason = (typed: string, names: string[]) =>
    assertThrows(() => linkAddress(typed, names), AddressRefused).reason;
  const names = ['', 'Sync.Example.com'];
  for (const typed of ['sync.example.com', 'SYNC.example.com.']) {
    assertEquals(reason(typed, names), 'public-name');
  }
  assertEquals(reason('', names), 'unusable');
  assertEquals(linkAddress(' vps.example.com', names), 'vps.example.com');
  // A Home without a public name has none to refuse.
  assertEquals(isPublicName('sync.example.com', ''), false);
});
