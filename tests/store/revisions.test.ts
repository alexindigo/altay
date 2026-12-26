import { assert, assertEquals } from '@std/assert';
import { MAX_REPLACES, parseEtag } from '#altay/crypto/etag.ts';
import { markOf, newId } from '#altay/crypto/ids.ts';
import { nameObject } from '#altay/crypto/tags.ts';
import { collectionKeys } from '#altay/crypto/keys.ts';
import {
  affectedBy,
  basisOfEtag,
  basisOfShown,
  isKnown,
  joinBases,
  loadRevision,
  objectRow,
  splitMarks,
  visibleRev,
} from '#altay/store/revisions.ts';
import { etagOf, event, single } from './setup.ts';

const marks = (count: number, letter: string) =>
  Array.from({ length: count }, (_, i) => letter + String(i).padStart(11, '0'));

Deno.test('at most 100 marks, and the directly replaced ones of all come first', () => {
  const one = { direct: ['a'], older: marks(120, 'x') };
  const two = { direct: ['b', 'a'], older: marks(5, 'y') };
  const joined = joinBases(one, two);
  assertEquals(joined.length, MAX_REPLACES);
  assertEquals(joined.slice(0, 3), ['a', 'b', 'x00000000000']);
  assertEquals(joinBases({ direct: [], older: [] }), []);
});

Deno.test('the basis of an unknown version is that version and its marks', async () => {
  const rev = `${newId()}.7`;
  const older = marks(2, 'x');
  assertEquals(await basisOfEtag({ rev, replaces: older }), {
    direct: [await markOf(rev)],
    older,
  });
});

Deno.test('marks are split as they were joined', () => {
  assertEquals(splitMarks(''), []);
  assertEquals(splitMarks('a,b'), ['a', 'b']);
});

Deno.test('coming and going revisions affect their objects and what they replace', () => {
  const affected = affectedBy([
    { object: 'x', replaces: ['a'] },
    { object: 'y', replaces: ['a', 'b'] },
  ]);
  assertEquals(affected.objects, new Set(['x', 'y']));
  assertEquals(affected.marks, new Set(['a', 'b']));
});

Deno.test('an edit replaces everything held, the latest first', async () => {
  const { node, entry, work } = await single();
  await using _ = node;
  const calendar = await work();
  const etags = [];
  for (const text of ['1', '2', '3']) {
    etags.push(etagOf(await calendar.put('x', event('u', text), {})));
  }
  const revs = etags.map((etag) => parseEtag(etag)!.rev);
  const [m1, m2, m3] = await Promise.all(revs.map(markOf));
  const { index } = await collectionKeys(entry);
  const object = await nameObject(index, 'x');
  await node.read((db) => {
    const basis = basisOfShown(db, entry.id, object);
    assertEquals(joinBases(basis), [m3, m2, m1]);
    assertEquals(basisOfShown(db, entry.id, 'none'), { direct: [], older: [] });
    assertEquals(visibleRev(objectRow(db, entry.id, object)), revs[2]);
    assertEquals(visibleRev(undefined), null);
    assertEquals(loadRevision(db, revs[2])?.replaces, [m2, m1]);
    assertEquals(loadRevision(db, 'none'), null);
  });
});

Deno.test('a node knows what it holds, what is replaced and what its log contains', async () => {
  const { node, entry, work } = await single();
  await using _ = node;
  const lost = { rev: `${newId()}.4`, replaces: marks(1, 'z') };
  const marked = await markOf(lost.rev);
  const known = (rev: string, mark: string) =>
    node.read((db) => isKnown(db, entry.id, rev, mark));
  assert(!await known(lost.rev, marked));
  const when = { match: [`"${lost.rev}~${lost.replaces[0]}"`] };
  const etag = etagOf(await (await work()).put('x', event('u'), when));
  assert(await known(lost.rev, marked));
  const { rev } = parseEtag(etag)!;
  assert(await known(rev, await markOf(rev)));
  const started = `${node.store.run}.1`;
  assert(await known(started, await markOf(started)));
  const later = `${node.store.run}.99`;
  assert(!await known(later, await markOf(later)));
});
