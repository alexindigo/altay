import { assertEquals, assertRejects } from '@std/assert';
import { isId } from '#altay/crypto/ids.ts';
import {
  isItemName,
  nameObject,
  propsObject,
  tagsOf,
  uidTag,
} from '#altay/crypto/tags.ts';
import { DELETED, ITEM, PROPS, sampleKeys } from './sample.ts';

const { index } = await sampleKeys();

Deno.test('names, UIDs and props never share a tag', async () => {
  const tags = [
    await nameObject(index, 'a'),
    await nameObject(index, 'b'),
    await uidTag(index, 'a'),
    await uidTag(index, ''),
    await propsObject(index),
  ];
  assertEquals(new Set(tags).size, tags.length);
  assertEquals(tags.every(isId), true);
});

Deno.test('a name is used as it is, without normalization', async () => {
  const composed = await nameObject(index, '\u00e9');
  assertEquals(composed === await nameObject(index, 'e\u0301'), false);
  assertEquals(composed === await nameObject(index, '%C3%A9'), false);
});

Deno.test('an empty name, a slash, a zero byte and a lone surrogate are refused', async () => {
  for (const name of ['', '/', 'a/b', 'a\0', '\ud800']) {
    assertEquals(isItemName(name), false);
    await assertRejects(() => nameObject(index, name), TypeError);
  }
  assertEquals(isItemName('a b%2F.ics'), true);
  await assertRejects(() => uidTag(index, '\ud800'), TypeError);
});

Deno.test('tagsOf picks the tags for each kind', async () => {
  const object = await nameObject(index, ITEM.name);
  assertEquals(await tagsOf(index, ITEM), {
    object,
    uidTag: await uidTag(index, ITEM.uid!),
  });
  assertEquals(await tagsOf(index, { ...ITEM, uid: null }), {
    object,
    uidTag: null,
  });
  assertEquals(await tagsOf(index, DELETED), { object, uidTag: null });
  assertEquals(await tagsOf(index, PROPS), {
    object: await propsObject(index),
    uidTag: null,
  });
});
