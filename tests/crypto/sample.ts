// Fixed values for the tests. None of them is a secret.
import type { Keyring, Plain } from '#altay/contract/revision.ts';
import { type Bytes, toBase32, toBase64 } from '#altay/crypto/bytes.ts';
import { type CollectionKeys, collectionKeys } from '#altay/crypto/keys.ts';
import type { Edit } from '#altay/crypto/revision.ts';

/** `length` bytes that count up from `start`. */
export function counting(start: number, length: number): Bytes {
  return Uint8Array.from({ length }, (_, i) => start + i);
}

export const sampleId = (start: number) => toBase32(counting(start, 16));
export const sampleRoot = (start: number) => toBase64(counting(start, 32));

export const KEY = sampleId(1);
export const OLD_KEY = sampleId(2);

export function sampleKeys(): Promise<CollectionKeys> {
  return collectionKeys({
    index: sampleRoot(0),
    seals: [
      { key: OLD_KEY, root: sampleRoot(50) },
      { key: KEY, root: sampleRoot(100) },
    ],
  });
}

export const EDIT: Edit = {
  collection: sampleId(3),
  rev: `${sampleId(4)}.7`,
  key: KEY,
  replaces: ['ab_-EFGHIJ09', 'zzzzzzzzzzzz'],
  time: 1798243200000,
};

export const ITEM: Plain & { kind: 'item' } = {
  kind: 'item',
  name: 'caf\u00e9 1.ics',
  contentType: 'text/calendar; charset=utf-8',
  uid: 'uid-1@example.test',
  body: '\uFEFFBEGIN:VCALENDAR\r\nSUMMARY:\u{1F382}\nEND:VCALENDAR\r\n',
};

export const PROPS: Plain & { kind: 'props' } = {
  kind: 'props',
  props: {
    displayName: 'Family',
    color: '#ff8800',
    order: 2,
    description: null,
    timezone: null,
    components: ['VEVENT', 'VTODO'],
  },
};

export const DELETED: Plain = { kind: 'deleted', name: ITEM.name };

export const KEYRING: Keyring = {
  account: sampleId(5),
  username: 'zo\u00eb',
  collections: [
    {
      path: 'work-k3v9q2mt',
      id: sampleId(3),
      type: 'calendar',
      access: 'write',
      index: sampleRoot(0),
      seals: [
        { key: OLD_KEY, root: sampleRoot(50) },
        { key: KEY, root: sampleRoot(100) },
      ],
    },
    {
      path: 'people-a2b3c4d5',
      id: sampleId(6),
      type: 'contacts',
      access: 'read',
      index: sampleRoot(10),
      seals: [{ key: sampleId(7), root: sampleRoot(20) }],
    },
  ],
};
