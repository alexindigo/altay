// A Home with people, made through the functions of the administration.
import { assert } from '@std/assert';
import type { Id } from '#altay/contract/ids.ts';
import type { Keyring, OtherEntry } from '#altay/contract/revision.ts';
import type { Collection, Session } from '#altay/contract/vault.ts';
import type { DeviceKind } from '#altay/admin/types.ts';
import { openKeyring } from '#altay/crypto/keyring.ts';
import { formatPassword } from '#altay/crypto/password.ts';
import { deviceById } from '#altay/store/access.ts';
import { listCollections } from '#altay/store/admin/collections.ts';
import { addDevice } from '#altay/store/admin/devices.ts';
import { addFirstAdmin, addMember } from '#altay/store/admin/people.ts';
import { rows } from '#altay/store/database.ts';
import { type NodeOptions, TestNode } from '../store/setup.ts';

export type Family = {
  node: TestNode;
  mara: Id;
  jun: Id;
  /** Mara's calendar, `Family`. */
  shared: Id;
};

/** Mara is the admin. */
export async function family(options: NodeOptions = {}): Promise<Family> {
  const node = new TestNode(options);
  const mara = await addFirstAdmin(
    node.store,
    { name: 'Mara Vale', username: 'mara', password: 'hash of mara' },
    { name: 'Family', color: '#226cd3' },
  );
  const jun = await addMember(
    node.store,
    { name: 'Jun Vale', username: 'jun', password: 'hash of jun' },
  );
  return { node, mara, jun, shared: await collectionNamed(node, 'Family') };
}

export async function collectionNamed(
  node: TestNode,
  name: string,
): Promise<Id> {
  const all = await node.store.read(listCollections);
  const found = all.find((one) => one.name === name);
  assert(found !== undefined, 'no such collection');
  return found.id;
}

export type Gadget = { id: Id; password: string; username: string };

export async function gadget(
  node: TestNode,
  person: Id,
  username: string,
  kind: DeviceKind = 'davx5',
  name: string | null = null,
): Promise<Gadget> {
  const { id, password } = await addDevice(node.store, { person, kind, name });
  return { id, username, password: formatPassword(password) };
}

export async function signIn(
  node: TestNode,
  { username, password }: Gadget,
): Promise<Session> {
  const session = await node.vault.unlock(username, password);
  assert(session !== null, 'the password was refused');
  return session;
}

/** What an app sees: names and access. */
export async function seenBy(
  node: TestNode,
  device: Gadget,
): Promise<Record<string, string>> {
  const all = await (await signIn(node, device)).collections();
  return Object.fromEntries(
    all.map(({ props, access }) => [props.displayName, access] as const)
      .sort(),
  );
}

export async function openNamed(
  node: TestNode,
  device: Gadget,
  name: string,
): Promise<Collection> {
  const all = await (await signIn(node, device)).collections();
  const found = all.find(({ props }) => props.displayName === name);
  assert(found !== undefined, 'not on this device');
  return found;
}

export async function keyringOf(node: TestNode, id: Id): Promise<Keyring> {
  const record = await node.read((db) => deviceById(db, id));
  assert(record?.unlock);
  return await openKeyring(record.unlock, record);
}

/** The types of the log entries, with the IDs of what they are about. */
export function logOf(node: TestNode): Promise<string[]> {
  type Row = { type: string; kind: string | null; data: string | null };
  return node.read((db) =>
    rows<Row>(
      db,
      `SELECT log.type, r.kind, log.data FROM log
       LEFT JOIN revisions r ON r.rev = log.rev ORDER BY log.seq`,
    ).map(({ type, kind, data }) => {
      if (kind !== null) return kind;
      const entry = { type, ...JSON.parse(data!) } as OtherEntry;
      switch (entry.type) {
        case 'device':
          return `device ${entry.record.device}`;
        case 'device-removed':
          return `device-removed ${entry.device}`;
        case 'collection-removed':
          return `collection-removed ${entry.id}`;
        case 'key-ready':
          return `key-ready ${entry.collection}`;
        default:
          return entry.type;
      }
    })
  );
}
