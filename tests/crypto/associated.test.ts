import { assertEquals, assertThrows } from '@std/assert';
import {
  type DeviceFields,
  keyringData,
  revisionData,
  type RevisionFields,
} from '#altay/crypto/associated.ts';
import { fromUtf8 } from '#altay/crypto/bytes.ts';
import { EDIT, sampleId, sampleRoot } from './sample.ts';

const REVISION: RevisionFields = {
  ...EDIT,
  object: sampleId(8),
  kind: 'item',
  uidTag: sampleId(9),
};
const DEVICE: DeviceFields = {
  device: sampleId(1),
  version: 3,
  verifier: sampleRoot(0),
};

Deno.test('the fields of a revision stand on their own lines', () => {
  assertEquals(
    fromUtf8(revisionData(REVISION)),
    [
      'altay/v1/revision',
      EDIT.collection,
      sampleId(8),
      EDIT.rev,
      EDIT.key,
      'ab_-EFGHIJ09,zzzzzzzzzzzz',
      'item',
      '1798243200000',
      sampleId(9),
    ].join('\n'),
  );
});

Deno.test('null and empty become a hyphen', () => {
  const lines = fromUtf8(
    revisionData({ ...REVISION, replaces: [], uidTag: null }),
  ).split('\n');
  assertEquals([lines[5], lines[8], lines.length], ['-', '-', 9]);
});

Deno.test('the fields of a device record stand on their own lines', () => {
  assertEquals(
    fromUtf8(keyringData(DEVICE)),
    `altay/v1/keyring\n${sampleId(1)}\n3\n${sampleRoot(0)}`,
  );
});

Deno.test('a malformed revision is refused', () => {
  const id = sampleId(1);
  const wrong: Record<keyof RevisionFields, unknown[]> = {
    collection: ['', '-', `${id}\n`, [id], null],
    object: ['', id.toUpperCase(), null],
    rev: [id, `${id}.01`, [`${id}.1`], null],
    key: ['', 1, undefined],
    replaces: [
      ['x'],
      [['abcdefghijkl']],
      Array(101).fill('abcdefghijkl'),
      null,
    ],
    kind: ['', 'other', ['item'], null],
    time: [-1, 1.5, '1', NaN, 2 ** 53, null],
    uidTag: ['', '-', undefined, [id]],
  };
  for (const [field, values] of Object.entries(wrong)) {
    for (const value of values) {
      const revision = { ...REVISION, [field]: value } as RevisionFields;
      assertThrows(() => revisionData(revision), TypeError, 'malformed', field);
    }
  }
  assertThrows(() => revisionData({ ...REVISION, kind: 'props' }), TypeError);
  assertThrows(() => revisionData({ ...REVISION, kind: 'deleted' }), TypeError);
});

Deno.test('a malformed device record is refused', () => {
  const wrong: Record<keyof DeviceFields, unknown[]> = {
    device: ['', null],
    version: [-1, '3', 0.5],
    verifier: ['', '-', 'c2hvcnQ=', null],
  };
  for (const [field, values] of Object.entries(wrong)) {
    for (const value of values) {
      const record = { ...DEVICE, [field]: value } as DeviceFields;
      assertThrows(() => keyringData(record), TypeError);
    }
  }
});
