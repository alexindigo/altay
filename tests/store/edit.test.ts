import { assert, assertEquals, assertRejects } from '@std/assert';
import type { Condition } from '#altay/contract/vault.ts';
import { TooLargeError } from '#altay/crypto/errors.ts';
import { formatEtag, parseEtag } from '#altay/crypto/etag.ts';
import { newId } from '#altay/crypto/ids.ts';
import { etagOf, isSealable, judge, toResult } from '#altay/store/edit.ts';
import { StorageFullError } from '#altay/store/store.ts';
import { etagOf as resultEtag, event, single } from './setup.ts';

const fails = (error: Error) => toResult(() => Promise.reject(error));

Deno.test('only errors that an app must know about become results', async () => {
  assertEquals(await fails(new TooLargeError()), { kind: 'too-large' });
  assertEquals(await fails(new StorageFullError()), { kind: 'storage-full' });
  await assertRejects(() => fails(new Error('other')), Error, 'other');
});

Deno.test('text that UTF-8 cannot hold cannot be sealed', () => {
  assert(isSealable({ kind: 'deleted', name: 'x' }));
  assert(!isSealable({ kind: 'deleted', name: '\ud800' }));
  assert(!isSealable({ kind: 'deleted', name: '' }));
});

Deno.test('of several ETags the shown one counts, then the first unknown one', async () => {
  const { node, entry, work } = await single();
  await using _ = node;
  const old = resultEtag(await (await work()).put('x', event('u'), {}));
  const now = resultEtag(await (await work()).put('x', event('u'), {}));
  const { rev } = parseEtag(now)!;
  assertEquals(await node.read((db) => etagOf(db, rev)), now);
  const lost = [1, 2].map((seq) =>
    formatEtag({ rev: `${newId()}.${seq}`, replaces: [] })
  );
  const shown = { rev, etag: now, tag: null };
  const verdict = (match: Condition['match'], there = true) =>
    node.store.read((db) =>
      judge(node.store, db, entry.id, there ? shown : null, { match })
    );
  assertEquals(await verdict(undefined), 'accepted');
  assertEquals(await verdict([lost[0], now]), 'accepted');
  assertEquals(await verdict([old, ...lost]), parseEtag(lost[0]));
  assertEquals(await verdict(lost, false), parseEtag(lost[0]));
  assertEquals(await verdict([old, '"foreign"']), 'refused');
  assertEquals(await verdict('*', false), 'refused');
  // The right position with other marks was not made by any node.
  const forged = now.replace(/~.*/, '~"');
  assertEquals(await verdict([forged]), 'refused');
});
