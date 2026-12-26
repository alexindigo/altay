import { assertEquals } from '@std/assert';
import { checkIf, parseIf } from '#altay/dav/if-header.ts';
import { parsePath } from '#altay/dav/paths.ts';
import type { Collection } from '#altay/contract/vault.ts';
import { event, family, PASSWORD } from './samples.ts';

Deno.test('the If header', () => {
  assertEquals(parseIf('(<urn:a> ["e"]) (Not <DAV:no-lock>)'), [
    {
      path: null,
      checks: [
        { not: false, kind: 'token', value: 'urn:a' },
        { not: false, kind: 'etag', value: '"e"' },
      ],
    },
    {
      path: null,
      checks: [{ not: true, kind: 'token', value: 'DAV:no-lock' }],
    },
  ]);
  assertEquals(
    parseIf('<https://h/dav/x> (<urn:a>) ([W/"(e)"]) </y> (Not ["z"])')
      ?.map((list) => [list.path, list.checks[0].value]),
    [['/dav/x', 'urn:a'], ['/dav/x', '"(e)"'], ['/y', '"z"']],
  );
  for (
    const text of [
      '',
      '()',
      '(["a b"])',
      'x',
      '(<urn:a>',
      '(<a>) </x> (<b>)',
      '</x>',
    ]
  ) {
    assertEquals(parseIf(text), null, text);
  }
});

Deno.test('what the If header says is checked again by the store', async () => {
  const session = (await family().unlock('anna', PASSWORD))!;
  const work = await session.collection('work') as Collection;
  const item = { contentType: 'text/calendar', body: event('a') };
  const { etag } = await work.put('a.ics', item, {}) as { etag: string };
  const { token } = await session.collection('work') as Collection;
  const target = parsePath('/dav/calendars/anna/work/a.ics');
  const check = (text: string) =>
    checkIf(session, new Headers({ if: text }), target);
  assertEquals(await check(`([${etag}])`), { match: [etag] });
  assertEquals(await check('(Not ["b"] Not ["c"])'), {
    noneMatch: ['"b"', '"c"'],
  });
  assertEquals(
    await check(`</dav/calendars/anna/work/> (<${token}>)`),
    { token },
  );
  assertEquals(await check('(Not <DAV:no-lock>)'), {});
});
