import { assertEquals, assertThrows } from '@std/assert';
import type { Keyring, Plain } from '#altay/contract/revision.ts';
import { fromUtf8, toUtf8 } from '#altay/crypto/bytes.ts';
import {
  readKeyring,
  readPlain,
  writeKeyring,
  writePlain,
} from '#altay/crypto/header.ts';
import { DELETED, ITEM, KEYRING, PROPS } from './sample.ts';

const partsOf = (header: unknown, body = '') => ({
  header: toUtf8(JSON.stringify(header)),
  body: toUtf8(body),
});

Deno.test('headers have exactly the fields of the design, in its order', () => {
  const headerOf = (plain: Plain) => fromUtf8(writePlain(plain).header);
  assertEquals(
    headerOf(ITEM),
    '{"name":"caf\u00e9 1.ics","contentType":"text/calendar; charset=utf-8","uid":"uid-1@example.test"}',
  );
  assertEquals(
    headerOf(PROPS),
    '{"displayName":"Family","color":"#ff8800","order":2,"description":null,"timezone":null,"components":["VEVENT","VTODO"]}',
  );
  assertEquals(headerOf(DELETED), '{"name":"caf\u00e9 1.ics"}');
});

Deno.test('only an item has a body, and it is the exact text', () => {
  assertEquals(fromUtf8(writePlain(ITEM).body), ITEM.body);
  assertEquals(writePlain(PROPS).body.length, 0);
  assertEquals(writePlain(DELETED).body.length, 0);
});

Deno.test('content is read back as written', () => {
  for (const plain of [ITEM, { ...ITEM, uid: null }, PROPS, DELETED]) {
    assertEquals(readPlain(plain.kind, writePlain(plain)), plain);
  }
  assertEquals(readKeyring(writeKeyring(KEYRING)), KEYRING);
});

Deno.test('unknown fields are ignored', () => {
  assertEquals(
    readPlain('deleted', partsOf({ name: 'a', later: 1 })),
    { kind: 'deleted', name: 'a' },
  );
  assertEquals(readKeyring(partsOf({ ...KEYRING, later: 1 })), KEYRING);
});

Deno.test('malformed content is refused', () => {
  const item = { name: 'a', contentType: 'b', uid: null };
  const props = PROPS.props;
  const wrong: [Plain['kind'], unknown, string?][] = [
    ['item', null],
    ['item', 'text'],
    ['item', { ...item, name: '' }],
    ['item', { ...item, name: 'a/b' }],
    ['item', { ...item, name: 1 }],
    ['item', { ...item, contentType: undefined }],
    ['item', { ...item, uid: undefined }],
    ['item', { ...item, uid: '\ud800' }],
    ['deleted', {}],
    ['deleted', { name: 'a' }, 'body'],
    ['props', { ...props, displayName: null }],
    ['props', { ...props, order: '1' }],
    ['props', { ...props, color: 1 }],
    ['props', { ...props, components: 'VEVENT' }],
    ['props', { ...props, components: [1] }],
    ['props', props, 'body'],
  ];
  for (const [kind, header, body] of wrong) {
    assertThrows(() => readPlain(kind, partsOf(header, body)), TypeError);
  }
  assertThrows(() =>
    readPlain('deleted', { header: toUtf8('{'), body: toUtf8('') })
  );
  assertThrows(() =>
    readPlain('item', { ...partsOf(item), body: Uint8Array.of(0xff) })
  );
});

Deno.test('content that would not be read back is not written', () => {
  const order = Number.POSITIVE_INFINITY;
  const wrong: Plain[] = [
    { ...ITEM, name: 'a/b' },
    { ...ITEM, body: '\ud800' },
    { ...ITEM, uid: '\ud800' },
    { kind: 'deleted', name: '' },
    { kind: 'props', props: { ...PROPS.props, order } },
  ];
  for (const plain of wrong) assertThrows(() => writePlain(plain), TypeError);
});

Deno.test('a malformed keyring is neither written nor read', () => {
  const [entry] = KEYRING.collections;
  const wrong = [
    { ...KEYRING, account: 'x' },
    { ...KEYRING, username: null },
    { ...KEYRING, collections: {} },
    ...[
      { ...entry, path: null },
      { ...entry, id: 'x' },
      { ...entry, type: 'tasks' },
      { ...entry, access: 'admin' },
      { ...entry, index: 'c2hvcnQ=' },
      { ...entry, seals: null },
      { ...entry, seals: [{ key: 'x', root: entry.index }] },
      { ...entry, seals: [{ key: entry.id, root: 'x' }] },
    ].map((changed) => ({ ...KEYRING, collections: [changed] })),
  ];
  for (const keyring of wrong) {
    assertThrows(() => writeKeyring(keyring as Keyring), TypeError);
    assertThrows(() => readKeyring(partsOf(keyring)), TypeError);
  }
  assertThrows(() => readKeyring(partsOf(KEYRING, 'body')), TypeError);
});
