import { assertEquals } from '@std/assert';
import type { Access } from '#altay/contract/revision.ts';
import { decidedGrants, followDecisions } from '#altay/store/admin/decided.ts';
import { accessOf, share } from '#altay/store/admin/collections.ts';
import type { Grant } from '#altay/store/admin/household.ts';
import { family, gadget, seenBy } from './family.ts';

const people = [
  { id: 'mara', role: 'admin' as const },
  { id: 'jun', role: 'member' as const },
  { id: 'nina', role: 'member' as const },
];
const grant = (
  collection: string,
  person: string,
  access: Access,
  owner = false,
): Grant => ({ collection, person, access, owner });
const device = (access: Record<string, Access>) =>
  new Map(Object.entries(access));
const sorted = (grants: Grant[]) =>
  grants.map((one) => Object.values(one).join(' ')).sort();

Deno.test('people have the lowest access of their devices', () => {
  const before = [
    grant('a', 'mara', 'write', true),
    grant('a', 'jun', 'write'),
    grant('a', 'nina', 'read'),
    grant('b', 'mara', 'write', true),
    grant('b', 'jun', 'write'),
  ];
  const after = decidedGrants(
    people,
    before,
    new Map([
      ['mara', [device({ a: 'write', b: 'write' })]],
      ['jun', [device({ a: 'write', b: 'write' }), device({ a: 'read' })]],
    ]),
  );
  assertEquals(
    sorted(after),
    sorted([
      grant('a', 'mara', 'write', true),
      grant('a', 'jun', 'read'),
      // Nobody has decided about a person without devices.
      grant('a', 'nina', 'read'),
      grant('b', 'mara', 'write', true),
    ]),
  );
});

Deno.test('a calendar from the Facade gets an owner', () => {
  const after = decidedGrants(
    people,
    [],
    new Map([
      ['jun', [device({ a: 'read', b: 'write', c: 'read' })]],
      ['nina', [device({ a: 'write', b: 'write' })]],
    ]),
  );
  assertEquals(
    sorted(after),
    sorted([
      grant('a', 'nina', 'write', true),
      grant('a', 'jun', 'read'),
      grant('b', 'jun', 'write', true),
      grant('b', 'nina', 'write'),
      grant('c', 'jun', 'read'),
      grant('c', 'mara', 'write', true),
    ]),
  );
});

Deno.test('the next change does not bring back what a restore took away', async () => {
  const { node, jun, shared } = await family();
  await using _ = node;
  await share(node.store, shared, jun, 'write');
  const phone = await gadget(node, jun, 'jun');
  const own = await node.store.read((db) => accessOf(db, jun));
  const decided = new Map(
    own.filter(({ owned }) => owned).map(({ id, access }) => [id, access]),
  );
  await node.store.write((db) =>
    Promise.resolve(
      node.store.commit(() =>
        followDecisions(db, new Map([[phone.id, decided]]))
      ),
    )
  );
  const later = await gadget(node, jun, 'jun');
  const rest = { "Jun's calendar": 'write', "Jun's contacts": 'write' };
  assertEquals(await seenBy(node, later), rest);
  assertEquals(await seenBy(node, phone), rest);
});
