import { assertEquals, assertRejects } from '@std/assert';
import { toBase64 } from '#altay/crypto/bytes.ts';
import {
  collectionKeys,
  deriveKey,
  deviceKeys,
  importIndexKey,
  importSealingKey,
  newRoot,
} from '#altay/crypto/keys.ts';
import { counting, KEY, OLD_KEY, sampleKeys, sampleRoot } from './sample.ts';

Deno.test('newRoot gives 32 new bytes', () => {
  assertEquals(newRoot().length, 32);
  assertEquals(toBase64(newRoot()) === toBase64(newRoot()), false);
});

Deno.test('each purpose gives its own key', async () => {
  const keys = [
    await deriveKey(counting(0, 32), 'seal'),
    await deriveKey(counting(0, 32), 'index'),
    await deriveKey(counting(0, 20), 'login'),
    await deriveKey(counting(0, 20), 'unlock'),
  ];
  assertEquals(new Set(keys.map(toBase64)).size, 4);
  assertEquals(keys.every((key) => key.length === 32), true);
});

Deno.test('a key input of the wrong length is refused', async () => {
  await assertRejects(() => deriveKey(counting(0, 20), 'seal'), TypeError);
  await assertRejects(() => deriveKey(counting(0, 20), 'index'), TypeError);
  await assertRejects(() => deriveKey(counting(0, 32), 'login'), TypeError);
  await assertRejects(() => deriveKey(counting(0, 32), 'unlock'), TypeError);
  await assertRejects(() => importSealingKey(counting(0, 16)), TypeError);
  await assertRejects(() => importIndexKey(counting(0, 16)), TypeError);
});

Deno.test('collectionKeys holds every seal key, and none can be exported', async () => {
  const keys = await sampleKeys();
  assertEquals([...keys.seals.keys()], [OLD_KEY, KEY]);
  assertEquals(
    [keys.index, ...keys.seals.values()].map((key) => key.extractable),
    [false, false, false],
  );
});

Deno.test('collectionKeys refuses malformed roots without repeating them', async () => {
  const seal = { key: KEY, root: sampleRoot(1) };
  const wrong = [
    { index: 'c2hvcnQ=', seals: [seal] },
    { index: 'secret%%', seals: [seal] },
    { index: sampleRoot(0), seals: [seal, seal] },
    { index: sampleRoot(0), seals: [{ key: 'x', root: sampleRoot(1) }] },
    { index: sampleRoot(0), seals: [{ key: KEY, root: 'secret%%' }] },
  ];
  for (const roots of wrong) {
    const error = await assertRejects(() => collectionKeys(roots), TypeError);
    assertEquals(error.message.includes('secret'), false);
  }
});

Deno.test('the verifier is not the unlock key and depends on the password', async () => {
  const one = await deviceKeys(counting(0, 20));
  const two = await deviceKeys(counting(1, 20));
  assertEquals(one.verifier === toBase64(one.unlock), false);
  assertEquals(one.verifier === two.verifier, false);
  assertEquals(toBase64(one.unlock) === toBase64(two.unlock), false);
});
