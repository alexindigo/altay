// The process that `crash.test.ts` kills. Says what it is about to do, and again once it was acknowledged.
import { writeAccess } from '#altay/store/access.ts';

import { event, listOf, login, open, type Phone, TestNode } from './setup.ts';
import { Random } from './random.ts';
import { fromBase64 } from '#altay/crypto/bytes.ts';

const [dir, seed, phoneText] = Deno.args;
const { unlock, ...rest } = JSON.parse(phoneText);
const phone: Phone = { ...rest, unlock: fromBase64(unlock) };
const random = new Random(Number(seed));

function say(line: unknown): void {
  const bytes = new TextEncoder().encode(JSON.stringify(line) + '\n');
  let at = 0;
  while (at < bytes.length) at += Deno.stdout.writeSync(bytes.subarray(at));
}

const node = new TestNode({ dir, durable: true });
const calendar = await open(node, phone, 'work');
const session = await login(node, phone);
const names = ['a', 'b', 'c', 'd', 'e', 'f'];
const shown = new Set((await listOf(calendar)).items.map(({ name }) => name));
say({ ready: true });

for (let i = 0;; i++) {
  const name = random.pick(names);
  const dice = random.below(10);
  const other = names.find((one) => !shown.has(one));
  if (dice < 2 && shown.has(name)) {
    say({ will: { kind: 'remove', name } });
    const result = await calendar.remove(name, {});
    if (result.kind !== 'ok') throw new Error(result.kind);
    shown.delete(name);
  } else if (dice < 4 && shown.has(name) && other !== undefined) {
    say({ will: { kind: 'move', name, to: other } });
    const from = { path: 'work', name };
    const to = { path: 'work', name: other };
    const result = await session.move(from, to, {}, false);
    if (result.kind !== 'ok') throw new Error(result.kind);
    shown.delete(name);
    shown.add(other);
  } else {
    const text = `${seed}-${i}-${'z'.repeat(random.below(20000))}`;
    const item = event(null, text);
    say({ will: { kind: 'put', name, body: item.body } });
    const result = await calendar.put(name, item, {});
    if (result.kind !== 'ok') throw new Error(result.kind);
    shown.add(name);
  }
  say({ done: true });
  if (random.chance(3)) await writeAccess(node.store, {});
}
