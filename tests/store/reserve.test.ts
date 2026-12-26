import { assert, assertEquals, assertThrows } from '@std/assert';
import { ReserveFile, ROOM_BYTES } from '#altay/store/reserve.ts';
import { withPath } from './temporary.ts';

const MIB = 1024 * 1024;
const sizeOf = (path: string) => Deno.statSync(path).size;

Deno.test('the reserve is a private file that gives space back in steps', async () => {
  await withPath((path) => {
    const reserve = new ReserveFile(path, 2.5 * MIB);
    assert(reserve.refill());
    assertEquals(sizeOf(path), 2.5 * MIB);
    assertEquals(Deno.statSync(path).mode! & 0o777, 0o600);
    assert(reserve.release());
    assertEquals(sizeOf(path), 1.5 * MIB);
    // Another process goes on with what is left.
    const next = new ReserveFile(path, 2.5 * MIB);
    assert(next.release());
    assert(next.release());
    assertEquals(sizeOf(path), 0);
    assert(!next.release());
    assert(next.refill());
    assertEquals(sizeOf(path), 2.5 * MIB);
  });
});

Deno.test('asking for room takes nothing', async () => {
  await withPath((path) => {
    const reserve = new ReserveFile(path, MIB);
    assert(reserve.hasRoom());
    assertEquals(sizeOf(path), MIB);
    // A process that ended while it asked has left more.
    Deno.truncateSync(path, MIB + ROOM_BYTES);
    assert(new ReserveFile(path, MIB).refill());
    assertEquals(sizeOf(path), MIB);
  });
});

Deno.test('a reserve that cannot be written says so', async () => {
  await withPath((path) => {
    const reserve = new ReserveFile(`${path}/no/folder`, MIB);
    assert(!reserve.refill());
    assert(!reserve.release());
    assert(!reserve.hasRoom());
  });
});

Deno.test('without a reserve there is nothing to give, but the disk is asked for room', async () => {
  await withPath((path) => {
    const none = new ReserveFile(path, 0);
    assert(none.refill());
    assert(!none.release());
    assertThrows(() => sizeOf(path), Deno.errors.NotFound);
    assert(none.hasRoom());
    assertEquals(sizeOf(path), 0);
    assert(!new ReserveFile(`${path}-no/folder`, 0).hasRoom());
  });
});
