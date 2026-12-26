import { assertEquals, assertRejects } from '@std/assert';
import type { Plain, Revision } from '#altay/contract/revision.ts';
import { MAX_ITEM_BYTES } from '#altay/contract/vault.ts';
import { revisionData } from '#altay/crypto/associated.ts';
import { pad, seal, sealedLength } from '#altay/crypto/envelope.ts';
import { OpenError, TooLargeError } from '#altay/crypto/errors.ts';
import { writePlain } from '#altay/crypto/header.ts';
import {
  openRevision,
  prepareRevision,
  REVISION_LIMITS,
  sealRevision,
} from '#altay/crypto/revision.ts';
import { tagsOf } from '#altay/crypto/tags.ts';
import {
  DELETED,
  EDIT,
  ITEM,
  OLD_KEY,
  PROPS,
  sampleId,
  sampleKeys,
} from './sample.ts';

const keys = await sampleKeys();

async function refused(revision: Revision, why: string): Promise<void> {
  const error = await assertRejects(
    () => openRevision(keys, revision),
    OpenError,
    'cannot open',
    why,
  );
  assertEquals(error.cause, undefined);
}

Deno.test('every kind opens again, with either key', async () => {
  for (const plain of [ITEM, { ...ITEM, uid: null }, PROPS, DELETED]) {
    for (const edit of [EDIT, { ...EDIT, key: OLD_KEY, replaces: [] }]) {
      const revision = await sealRevision(keys, edit, plain);
      const { sealed, ...fields } = revision;
      assertEquals(fields, {
        ...edit,
        ...await tagsOf(keys.index, plain),
        kind: plain.kind,
      });
      assertEquals(sealed.length > 0, true);
      assertEquals(await openRevision(keys, revision), plain);
    }
  }
});

Deno.test('a revision survives JSON', async () => {
  const revision = await sealRevision(keys, EDIT, ITEM);
  const copy = JSON.parse(JSON.stringify(revision));
  assertEquals(await openRevision(keys, copy), ITEM);
});

Deno.test('a change of any associated field is refused', async () => {
  const revision = await sealRevision(keys, EDIT, ITEM);
  const [first, second] = EDIT.replaces;
  const changes: Record<keyof Omit<Revision, 'sealed'>, unknown[]> = {
    collection: [sampleId(30), ''],
    object: [sampleId(30), revision.uidTag],
    rev: [`${sampleId(4)}.8`, `${sampleId(30)}.7`],
    key: [OLD_KEY, sampleId(30)],
    replaces: [[], [first], [second, first], [first, second, first]],
    kind: ['props', 'deleted', 'other'],
    time: [EDIT.time + 1, 0, null],
    uidTag: [null, sampleId(30), revision.object],
  };
  for (const [field, values] of Object.entries(changes)) {
    for (const value of values) {
      await refused({ ...revision, [field]: value } as Revision, field);
    }
  }
});

Deno.test('a kind without a UID cannot become another kind', async () => {
  const revision = await sealRevision(keys, EDIT, DELETED);
  await refused({ ...revision, kind: 'item' }, 'kind');
  await refused({ ...revision, kind: 'props' }, 'kind');
});

Deno.test('a malformed or foreign seal is refused', async () => {
  const revision = await sealRevision(keys, EDIT, ITEM);
  const other = await sealRevision(keys, EDIT, { ...ITEM, name: 'other' });
  for (const sealed of ['', 'AQ==', '%', other.sealed, null, undefined]) {
    await refused({ ...revision, sealed } as Revision, String(sealed));
  }
  await refused(null as unknown as Revision, 'null');
});

/** Sealed with the right key by somebody who does not follow the rules. */
async function forge(tags: Plain, content: Plain): Promise<Revision> {
  const { fields } = await prepareRevision(keys.index, EDIT, tags);
  const plaintext = pad(writePlain(content), REVISION_LIMITS);
  const key = keys.seals.get(EDIT.key)!;
  return {
    ...fields,
    sealed: await seal(key, revisionData(fields), plaintext),
  };
}

Deno.test('tags that do not belong to the content are refused', async () => {
  assertEquals(await openRevision(keys, await forge(ITEM, ITEM)), ITEM);
  await refused(await forge(ITEM, { ...ITEM, name: 'other' }), 'name');
  await refused(await forge(ITEM, { ...ITEM, uid: 'other' }), 'uid');
  await refused(await forge(ITEM, { ...ITEM, uid: null }), 'no uid');
  await refused(await forge({ ...ITEM, uid: null }, ITEM), 'hidden uid');
  await refused(await forge(DELETED, ITEM), 'body');
});

Deno.test('sealing needs a known key and well-formed values', async () => {
  const wrong = [
    { ...EDIT, key: sampleId(30) },
    { ...EDIT, rev: 'x' },
    { ...EDIT, time: 0.5 },
    { ...EDIT, replaces: Array(101).fill(EDIT.replaces[0]) },
  ];
  for (const edit of wrong) {
    await assertRejects(() => sealRevision(keys, edit, ITEM), TypeError);
  }
});

Deno.test('the limits count bytes, and the largest revision fits a page', async () => {
  const body = '\u00e9'.repeat(MAX_ITEM_BYTES / 2);
  const revision = await sealRevision(keys, EDIT, { ...ITEM, body });
  assertEquals(await openRevision(keys, revision), { ...ITEM, body });
  assertEquals(sealedLength(REVISION_LIMITS) < 8 * 1024 * 1024 - 8192, true);

  const large: Plain[] = [
    { ...ITEM, body: body + 'x' },
    { ...ITEM, uid: 'x'.repeat(64 * 1024) },
    { kind: 'props', props: { ...PROPS.props, description: body } },
  ];
  for (const plain of large) {
    await assertRejects(() => sealRevision(keys, EDIT, plain), TooLargeError);
  }
});

Deno.test('prepareRevision keeps its own copy of replaces', async () => {
  const replaces = [...EDIT.replaces];
  const { fields, associated } = await prepareRevision(
    keys.index,
    { ...EDIT, replaces },
    ITEM,
  );
  replaces.pop();
  assertEquals(fields.replaces, EDIT.replaces);
  assertEquals(associated, revisionData(fields));
});
