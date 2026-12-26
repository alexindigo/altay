// What both nodes store and exchange. See the Home-Facade API, sections 5, 6 and 8.3.
import type { Cut, Id, Mark, Position, Run } from './ids.ts';

export type CollectionType = 'calendar' | 'contacts';
export type Access = 'read' | 'write';

export type Revision = {
  collection: Id;
  /** Derived from the item name with the index key. */
  object: string;
  rev: Position;
  /** ID of the seal key. */
  key: Id;
  /** Directly replaced revisions first, then older ones. At most 100. */
  replaces: Mark[];
  kind: 'item' | 'props' | 'deleted';
  /** Milliseconds, by the clock of the node that accepted the edit. */
  time: number;
  uidTag: string | null;
  /** Base64. Never empty, also for deletions. */
  sealed: string;
};

export type Props = {
  displayName: string;
  color: string | null;
  order: number | null;
  description: string | null;
  timezone: string | null;
  /** Fixed when the collection is created. */
  components: string[];
};

/** The decrypted content of a revision. */
export type Plain =
  | {
    kind: 'item';
    name: string;
    contentType: string;
    uid: string | null;
    body: string;
  }
  | { kind: 'props'; props: Props }
  | { kind: 'deleted'; name: string };

export type CollectionRoots = {
  /** Base64, 32 bytes. */
  index: string;
  /** The last one is the newest. */
  seals: { key: Id; root: string }[];
};

export type KeyringEntry = CollectionRoots & {
  path: string;
  id: Id;
  type: CollectionType;
  access: Access;
};

export type Keyring = {
  account: Id;
  username: string;
  collections: KeyringEntry[];
};

export type DeviceRecord = {
  device: Id;
  version: number;
  /** Base64 SHA-256 of the login key. */
  verifier: string;
  /** The keyring, sealed with the unlock key. */
  keyring: string;
};

/**
 * What stays of a conflict that Home deleted (section 7.5 of the API). It has no content. For 7.2 it counts like a
 * version that replaces all of these, so nothing of it comes back.
 */
export type ClearedMark = {
  collection: Id;
  /** The version that was deleted. */
  rev: Position;
  /** Everything that it, and what was deleted with it, had replaced. Not limited to 100. */
  replaces: Mark[];
};

export type OtherEntry =
  | { type: 'started' }
  | { type: 'merged' }
  | { type: 'key-ready'; collection: Id; key: Id }
  | { type: 'device'; record: DeviceRecord }
  | { type: 'device-removed'; device: Id }
  | { type: 'collection-removed'; id: Id }
  | { type: 'rejected'; rev: Position }
  | ({ type: 'cleared' } & ClearedMark);

/**
 * From a Facade only: an edit that an app lost with 412 (amendment 14). Sealed like a revision, with `rev` as
 * the position of this entry and without `replaces`, but it is never held and never replaces anything.
 */
export type RefusedEntry = {
  type: 'refused';
  /** Whose edit it was. */
  device: Id;
  revision: Revision;
};

export type Entry =
  & { at: Position }
  & ({ type: 'revision'; revision: Revision } | RefusedEntry | OtherEntry);

export type LogPage = { entries: Entry[]; through: Cut; head: Cut };

export type State = {
  time: number;
  head: Cut;
  processed: Cut;
  confirmed: Cut;
  runs: Run[];
  peerRuns: Run[];
};
