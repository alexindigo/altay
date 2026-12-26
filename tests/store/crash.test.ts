// Killed at random points, the store must have everything it acknowledged, and nothing half done.
import { assert, assertEquals } from '@std/assert';
import { fromFileUrl } from '@std/path';
import { toBase64 } from '#altay/crypto/bytes.ts';
import { rows } from '#altay/store/database.ts';
import { readNode } from '#altay/store/log.ts';
import { histories, Random, seedAt, setting } from './random.ts';
import {
  addToHome,
  allOf,
  newEntry,
  newPhone,
  open,
  type Phone,
  requireConsistent,
  TestNode,
} from './setup.ts';

type Will =
  | { kind: 'put'; name: string; body: string }
  | { kind: 'remove'; name: string }
  | { kind: 'move'; name: string; to: string };
type Line = { ready?: true; will?: Will; done?: true };
type Bodies = Record<string, string>;

function after(bodies: Bodies, will: Will): Bodies {
  const { [will.name]: old, ...rest } = bodies;
  if (will.kind === 'remove') return rest;
  if (will.kind === 'move') return { ...rest, [will.to]: old };
  return { ...rest, [will.name]: will.body };
}

/** Lets it write for a while, kills it, and returns what it had said. */
async function writeAndKill(
  dir: string,
  phone: Phone,
  seed: number,
  wait: number,
): Promise<Line[]> {
  const { unlock, ...rest } = phone;
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      'run',
      '--allow-read',
      '--allow-write',
      '--allow-env',
      fromFileUrl(new URL('./crash-writer.ts', import.meta.url)),
      dir,
      String(seed),
      JSON.stringify({ ...rest, unlock: toBase64(unlock) }),
    ],
    stdout: 'piped',
    stderr: 'inherit',
  }).spawn();
  let text = '';
  let killing = false;
  const decoder = new TextDecoder();
  for await (const bytes of child.stdout) {
    text += decoder.decode(bytes, { stream: true });
    if (killing || !text.includes('\n')) continue;
    killing = true;
    setTimeout(() => child.kill('SIGKILL'), wait);
  }
  const { signal } = await child.status;
  assertEquals(signal, 'SIGKILL');
  return text.split('\n').slice(0, -1).map((line) => JSON.parse(line));
}

const denied =
  Deno.permissions.querySync({ name: 'run', command: Deno.execPath() })
    .state !== 'granted';

Deno.test({
  name: 'a killed process loses nothing that it acknowledged',
  // `deno task test` does not allow other processes. Run this file with --allow-run as well.
  ignore: denied,
  fn: async () => {
    const { seed } = histories('crash', 1);
    const rounds = setting('ALTAY_CRASHES', 25, 1);
    const dir = Deno.makeTempDirSync();
    const entry = newEntry('work');
    const phone = await newPhone([entry]);
    const first = new TestNode({ dir });
    await addToHome(first, [entry], [phone]);
    await first.store.close();
    let expected: Bodies = {};
    let writes = 0;
    let unknown = 0;
    for (let round = 0; round < rounds; round++) {
      const wait = new Random(seedAt(seed, round)).below(1500);
      const said = await writeAndKill(dir, phone, seedAt(seed, round), wait);
      let open_: Will | null = null;
      for (const { will, done } of said) {
        if (will) open_ = will;
        if (!done) continue;
        expected = after(expected, open_!);
        open_ = null;
        writes++;
      }
      const node = new TestNode({ dir });
      const bodies: Bodies = {};
      for (
        const { name, body } of await allOf(await open(node, phone, 'work'))
      ) {
        bodies[name] = body;
      }
      // The last write was not acknowledged. It happened completely, or not at all.
      const maybe = open_ === null ? expected : after(expected, open_);
      const same = JSON.stringify(sorted(bodies));
      if (same !== JSON.stringify(sorted(expected))) {
        assertEquals(
          sorted(bodies),
          sorted(maybe),
          `seed ${seedAt(seed, round)}`,
        );
        unknown++;
      }
      expected = bodies;
      await requireConsistent(node);
      await requireWholeLog(node);
      await node.store.close();
    }
    console.log(
      `${rounds} kills, ${writes} writes, ${unknown} finished unheard`,
    );
    assert(writes > 0);
    Deno.removeSync(dir, { recursive: true });
  },
});

const sorted = (bodies: Bodies) =>
  Object.entries(bodies).sort(([a], [b]) => a < b ? -1 : 1);

/** No position is missing or used twice, and every revision has one. */
async function requireWholeLog(node: TestNode): Promise<void> {
  await node.read((db) => {
    type Run = { run: string; first: number; last: number };
    let last = 0;
    for (const one of rows<Run>(db, 'SELECT * FROM runs ORDER BY first')) {
      assertEquals(one.first, last + 1);
      last = one.last;
    }
    assertEquals(readNode(db).seq, last);
    const outside = rows(
      db,
      `SELECT rev FROM revisions r WHERE NOT EXISTS (SELECT 1 FROM runs
         WHERE CAST(substr(r.rev, 28) AS INTEGER) BETWEEN first AND last
           AND run = substr(r.rev, 1, 26))`,
    );
    assertEquals(outside, []);
    assertEquals(rows(db, 'PRAGMA integrity_check'), [
      { integrity_check: 'ok' },
    ]);
  });
}
