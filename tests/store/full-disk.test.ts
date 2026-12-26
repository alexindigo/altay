// With a disk that is really full. `ALTAY_SMALL_DISK` names an empty folder on a small file system, such as
//   unshare -Urm bash -c 'mount -t tmpfs -o size=40m none DIR && ALTAY_SMALL_DISK=DIR deno task test'
import { assert, assertEquals } from '@std/assert';
import { ReserveFile } from '#altay/store/reserve.ts';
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
    const reserve = new ReserveFile(`${dir}/altay.sqlite-reserve`);
    const node = new TestNode({ dir, reserve, durable: true });
    const other = `${dir}/other`;
    try {
      const entry = newEntry('work');
      const phone = await newPhone([entry]);
      await addToHome(node, [entry], [phone]);
      let calendar = await open(node, phone, 'work');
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
      await node.restart();
      calendar = await open(node, phone, 'work');
      const names = Object.keys(await shownIn(calendar));
      assertEquals(names.length, stored);
      for (const name of names) {
        assertEquals((await calendar.remove(name, {})).kind, 'ok');
      }
      assertEquals(await shownIn(calendar), {});
      assertEquals(
        (await calendar.put('x', event('x'), {})).kind,
        'storage-full',
      );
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
