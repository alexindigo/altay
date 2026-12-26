import { assertEquals } from '@std/assert';
import { addressGroup, Connections } from '#altay/net/connections.ts';

Deno.test('addressGroup keeps IPv4 and halves IPv6', () => {
  for (
    const [address, group] of [
      ['203.0.113.7', '203.0.113.7'],
      ['::ffff:203.0.113.7', '203.0.113.7'],
      ['::FFFF:203.0.113.7', '203.0.113.7'],
      ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
      ['2001:0DB8:0001:2::6', '2001:db8:1:2'],
      ['2001:db8::1', '2001:db8:0:0'],
      ['2001:db8:0:0:1:2:3:4', '2001:db8:0:0'],
      ['::1', '0:0:0:0'],
      ['fe80::1%eth0', 'fe80:0:0:0'],
      ['1:2:3:4:5:6:7::', '1:2:3:4'],
      [undefined, ''],
    ] as const
  ) assertEquals(addressGroup(address), group);
});

Deno.test('connections are counted by address', () => {
  const held = new Connections<string>();
  held.enter('a', '10.0.0.1');
  held.enter('b', '::ffff:10.0.0.1');
  held.enter('c', '10.0.0.2');
  held.enter('a', '10.0.0.1'); // Named again, not counted twice.
  assertEquals([held.count('10.0.0.1'), held.count('10.0.0.2')], [2, 1]);
  held.leave('a');
  held.leave('a');
  held.leave('unknown');
  assertEquals([held.count('10.0.0.1'), held.size], [1, 2]);
  held.leave('b');
  held.leave('c');
  assertEquals([held.count('10.0.0.1'), held.size], [0, 0]);
});

Deno.test('excess names the oldest of a crowded address, then of all', () => {
  const held = new Connections<number>();
  const limits = { perAddress: 2, total: 4 };
  const enter = (key: number, address: string) => {
    held.enter(key, address);
    return held.excess(address, limits);
  };
  assertEquals(enter(1, '10.0.0.1'), undefined);
  assertEquals(enter(2, '10.0.0.2'), undefined);
  assertEquals(enter(3, '10.0.0.2'), undefined);
  assertEquals(enter(4, '10.0.0.2'), 2);
  held.leave(2);
  assertEquals(enter(5, '10.0.0.3'), undefined);
  assertEquals(enter(6, '10.0.0.4'), 1);
});
