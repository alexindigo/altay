import { assertEquals, assertThrows } from '@std/assert';
import {
  callFor,
  calls,
  enrollRequest,
  position,
} from '#altay/net/link-calls.ts';
import { LinkError, linkErrorOf } from '#altay/net/link-error.ts';
import { Sessions } from '#altay/net/sessions.ts';
import { BadShape } from '#altay/net/shape.ts';
import { HOME, RUN } from './link-fixture.ts';

const AT = `${RUN}.12`;
const revision = {
  collection: HOME,
  object: HOME,
  rev: AT,
  key: HOME,
  replaces: ['AAAAAAAA-_09'],
  kind: 'item',
  time: 5,
  uidTag: null,
  sealed: 'QUFB',
};
const record = {
  device: HOME,
  version: 1,
  verifier: 'QUFB',
  keyring: 'QUFB',
};
const entries = [
  { at: AT, type: 'started' },
  { at: AT, type: 'merged' },
  { at: AT, type: 'key-ready', collection: HOME, key: HOME },
  { at: AT, type: 'device', record },
  { at: AT, type: 'device-removed', device: HOME },
  { at: AT, type: 'collection-removed', id: HOME },
  { at: AT, type: 'rejected', rev: AT },
  {
    at: AT,
    type: 'cleared',
    collection: AT.slice(0, 26),
    rev: AT,
    replaces: ['ab_-EFGHIJ09'],
  },
  { at: AT, type: 'revision', revision },
];

Deno.test('every kind of log entry passes unchanged', () => {
  const push = { after: null, entries, through: AT, head: AT, answers: 0 };
  assertEquals<unknown>(calls.push.request(push), push);
});

Deno.test('wrong entries are refused', () => {
  const push = (entry: unknown) => () =>
    calls.push.request({
      after: null,
      entries: [entry],
      through: AT,
      head: AT,
      answers: 0,
    });
  for (
    const entry of [
      { type: 'started' },
      { at: AT, type: 'other' },
      { at: AT, type: 'revision' },
      { at: AT, type: 'device', record: { ...record, version: 0 } },
      ...[
        { sealed: '' },
        { kind: 'other' },
        { replaces: Array(101).fill('AAAAAAAA-_09') },
        { replaces: ['short'] },
        { collection: '../x' },
        { time: -1 },
      ].map((change) => ({
        at: AT,
        type: 'revision',
        revision: { ...revision, ...change },
      })),
    ]
  ) assertThrows(push(entry), BadShape);
});

Deno.test('merge carries entries without a position', () => {
  const page = {
    home: AT,
    entries: entries.slice(1, 7).map(({ at: _, ...rest }) => rest),
    rejected: [AT],
    revisions: [revision],
  };
  assertEquals<unknown>(calls.merge.request(page), page);
});

Deno.test('position', () => {
  assertEquals(position(`${RUN}.0`), `${RUN}.0`);
  for (
    const text of ['', RUN, `${RUN}.`, `${RUN}.01`, `${RUN}.-1`, `${RUN}.1\n`]
  ) assertThrows(() => position(text), BadShape);
  assertThrows(() => position(`${RUN}.9999999999999999`), BadShape);
});

Deno.test('changes waits 30 seconds at most', () => {
  const request = { after: null, wait: 30, rejected: [] };
  assertEquals(calls.changes.request(request), request);
  assertThrows(() => calls.changes.request({ ...request, wait: 31 }), BadShape);
});

Deno.test('putTls takes a DNS name in lower case', () => {
  const put = (name: string) => () =>
    calls.putTls.request({ name, key: 'k', mode: 'staging' });
  put('dav.example.org')();
  put('a-1.xn--p1ai')();
  for (
    const name of [
      'example',
      'Example.org',
      '127.0.0.1',
      '*.example.org',
      'a..org',
      '-a.org',
      'a.org.',
      'a.org/x',
      `${'a.'.repeat(130)}org`,
    ]
  ) assertThrows(put(name), BadShape);
});

Deno.test('enrollRequest takes any text as a try', () => {
  const request = { secret: '', node: HOME, protocols: [1] };
  assertEquals(enrollRequest(request), request);
  assertThrows(() => enrollRequest({ ...request, secret: null }), BadShape);
});

Deno.test('callFor needs the method and the exact path', () => {
  assertEquals(callFor('GET', 'tls'), 'getTls');
  assertEquals(callFor('PUT', 'tls'), 'putTls');
  assertEquals(callFor('POST', 'tls'), null);
  assertEquals(callFor('POST', 'enroll'), null);
  assertEquals(callFor('POST', 'Hello'), null);
});

Deno.test('errors of the table have their status, others are not errors of the link', () => {
  const table = {
    unauthorized: 401,
    version_unsupported: 426,
    hello_needed: 409,
    wrong_cut: 409,
    full_needed: 409,
    storage_full: 507,
    bad_request: 400,
    bad_secret: 403,
    paired: 409,
  } as const;
  for (const [code, status] of Object.entries(table)) {
    assertEquals(linkErrorOf({ error: code }, undefined)?.status, status);
  }
  assertEquals(
    linkErrorOf({ error: 'wrong_cut' }, AT)?.processed,
    new LinkError('wrong_cut', AT).processed,
  );
  assertEquals(linkErrorOf({ error: 'toString' }, undefined), null);
  assertEquals(linkErrorOf(null, undefined), null);
});

Deno.test('a session is known by its id, its peer, and only while it is the last', () => {
  const sessions = new Sessions();
  assertEquals(sessions.find(undefined, 'a'), null);
  const first = sessions.begin('a');
  assertEquals(sessions.find(first.id, 'a'), first);
  assertEquals(sessions.find(first.id, 'b'), null);
  assertEquals(sessions.find('', 'a'), null);
  const second = sessions.begin('a');
  assertEquals([first.signal.aborted, second.signal.aborted], [true, false]);
  assertEquals(sessions.find(first.id, 'a'), null);
  assertEquals([sessions.isPresent(first), sessions.isPresent(second)], [
    false,
    true,
  ]);
  sessions.end();
  assertEquals([second.signal.aborted, sessions.isPresent(second)], [
    true,
    false,
  ]);
});
