// With a disk that is really full. `ALTAY_SMALL_DISK` names an empty folder on a small file system, such as
//   unshare -Urm bash -c 'mount -t tmpfs -o size=40m none DIR && ALTAY_SMALL_DISK=DIR deno task test'
import { assert, assertEquals } from '@std/assert';
import { RESERVE_BYTES, ReserveFile } from '#altay/store/reserve.ts';
import {
  addToHome,
  event,
  newEntry,
  newPhone,
  open,
  requireConsistent,
  shownIn,
  TestNode,
} from './setup.ts';

const dir = Deno.env.get('ALTAY_SMALL_DISK');

Deno.test({
  name: 'a disk that is really full refuses edits, not deletions or a restart',
  ignore: dir === undefined,
  fn: async () => {
    const kept = `${dir}/altay.sqlite-reserve`;
    const reserve = new ReserveFile(kept);
    const node = new TestNode({ dir, reserve, durable: true });
    const other = `${dir}/other`;
    try {
      const entry = newEntry('work');
      const phone = await newPhone([entry]);
      await addToHome(node, [entry], [phone]);
      let calendar = await open(node, phone, 'work');
      // It is full for a while, and then it is not.
      fill(other);
      const early = await calendar.put('early', event('early'), {});
      assertEquals(early.kind, 'storage-full');
      assertEquals(node.store.isFull(), true);
      remove(other);
      assertEquals(node.store.isFull(), false);
      let stored = 0;
      for (let i = 0; i < 1000; i++) {
        const text = 'a'.repeat(i < 300 ? 100000 : 500);
        const result = await calendar.put(`n${i}`, event(`u${i}`, text), {});
        if (result.kind === 'ok') stored++;
        else assertEquals(result.kind, 'storage-full');
      }
      assert(stored > 10 && stored < 1000);
      // Something else takes the last bytes.
      fill(other);
      assertEquals(
        (await calendar.put('x', event('x'), {})).kind,
        'storage-full',
      );
      assertEquals(node.store.isFull(), true);
      await node.restart();
      calendar = await open(node, phone, 'work');
      const names = Object.keys(await shownIn(calendar));
      assertEquals(names.length, stored);
      for (const name of names) {
        assertEquals((await calendar.remove(name, {})).kind, 'ok');
      }
      assertEquals(await shownIn(calendar), {});
      // The deletions may have given so much back that there is room again, but only beside the whole reserve.
      const last = await calendar.put('x', event('x'), {});
      if (last.kind === 'ok') {
        assertEquals(Deno.statSync(kept).size, RESERVE_BYTES);
      } else assertEquals(last.kind, 'storage-full');
      remove(other);
      await requireConsistent(node);
      console.log(`${stored} items stored and deleted`);
    } finally {
      remove(other); // first, because closing may need space
      await node.store.close();
    }
  },
});

function remove(path: string): void {
  try {
    Deno.removeSync(path);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
}

function fill(path: string): void {
  const file = Deno.openSync(path, { write: true, create: true });
  const block = new Uint8Array(4096);
  try {
    while (true) file.writeSync(block);
  } catch {
    file.close();
  }
}
