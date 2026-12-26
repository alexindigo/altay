import { assertEquals } from '@std/assert';
import { parseIf } from '#altay/dav/if-header.ts';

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
  for (const text of ['', '()', 'x', '(<urn:a>', '(<a>) </x> (<b>)', '</x>']) {
    assertEquals(parseIf(text), null, text);
  }
});
