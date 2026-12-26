import { assertEquals, assertThrows } from '@std/assert';
import {
  bothConditions,
  conditionOf,
  depthOf,
  destinationOf,
  overwriteOf,
  parseEntityTags,
} from '#altay/dav/headers.ts';
import { DavError } from '#altay/dav/http.ts';
import { parseMediaType } from '#altay/dav/media-type.ts';
import { parseLogin, plainUsername } from '#altay/dav/auth.ts';
import { basic } from './samples.ts';

function statusOf(run: () => unknown): number {
  return assertThrows(run, DavError).status;
}

Deno.test('Depth', () => {
  assertEquals(depthOf(new Headers(), 'infinity'), 'infinity');
  assertEquals(depthOf(new Headers({ depth: 'Infinity' }), '0'), 'infinity');
  assertEquals(depthOf(new Headers({ depth: '1' }), '0'), '1');
  assertEquals(statusOf(() => depthOf(new Headers({ depth: '2' }), '0')), 400);
});

Deno.test('lists of entity tags', () => {
  assertEquals(parseEntityTags('"a", W/"b,c" ,"\u00fc"'), [
    { weak: false, tag: '"a"' },
    { weak: true, tag: '"b,c"' },
    { weak: false, tag: '"\u00fc"' },
  ]);
  for (
    const text of ['', 'a', '"a', '"a" "b"', ',', '"a b"', '"a\tb"', '"\x7f"']
  ) {
    assertEquals(parseEntityTags(text), null, text);
  }
});

Deno.test('If-Match compares strongly and If-None-Match weakly', () => {
  assertEquals(
    conditionOf(
      new Headers({ 'if-match': '"a", W/"b"', 'if-none-match': 'W/"c"' }),
    ),
    { match: ['"a"'], noneMatch: ['"c"'] },
  );
  assertEquals(
    conditionOf(new Headers({ 'if-match': '*', 'if-none-match': '*' })),
    { match: '*', noneMatch: '*' },
  );
  assertEquals(conditionOf(new Headers()), {});
  assertEquals(
    statusOf(() => conditionOf(new Headers({ 'if-match': 'abc' }))),
    400,
  );
});

Deno.test('a long entity tag stays whole', () => {
  const tag = `"${'a'.repeat(1248)}"`;
  assertEquals(conditionOf(new Headers({ 'if-match': tag })).match, [tag]);
});

Deno.test('Overwrite', () => {
  assertEquals(overwriteOf(new Headers()), true);
  assertEquals(overwriteOf(new Headers({ overwrite: 'F' })), false);
  assertEquals(
    statusOf(() => overwriteOf(new Headers({ overwrite: 'x' }))),
    400,
  );
});

Deno.test('media types', () => {
  assertEquals(
    parseMediaType('Text/Calendar; component=VEVENT;Charset="UTF-8"'),
    {
      type: 'text/calendar',
      charset: 'utf-8',
    },
  );
  assertEquals(parseMediaType('text/vcard'), {
    type: 'text/vcard',
    charset: null,
  });
});

Deno.test('a semicolon in quotes does not end a parameter', () => {
  const charsetOf = (parameters: string) =>
    parseMediaType(`application/xml; ${parameters}`).charset;
  assertEquals(charsetOf('note="x;charset=iso-8859-1;y"'), null);
  assertEquals(charsetOf('note="a\\";charset=x;"; charset="utf-8"'), 'utf-8');
  // A quote that never ends is a character like others.
  assertEquals(charsetOf('note="x; charset=utf-8'), 'utf-8');
});

Deno.test('Destination: our host, whatever the scheme and port', () => {
  const at = (destination: string, forwarded?: string) =>
    destinationOf(
      new Request('http://cal.example:8080/dav/', {
        headers: {
          destination,
          ...(forwarded === undefined ? {} : { 'x-forwarded-host': forwarded }),
        },
      }),
    );
  assertEquals(at('/dav/a%20b'), '/dav/a%20b');
  assertEquals(at('https://cal.example/dav/x'), '/dav/x');
  assertEquals(at('https://CAL.example:443/dav/x'), '/dav/x');
  assertEquals(at('https://out.example/dav/x', 'out.example'), '/dav/x');
  assertEquals(statusOf(() => at('https://other.example/dav/x')), 502);
  assertEquals(statusOf(() => at('//other.example/dav/x')), 400);
  // To a URL parser these name a host too.
  assertEquals(statusOf(() => at('/\\other.example/dav/x')), 502);
  assertEquals(statusOf(() => at('/\t/other.example/dav/x')), 502);
  assertEquals(statusOf(() => at('dav/x')), 400);
  assertEquals(
    statusOf(() => destinationOf(new Request('http://cal.example/'))),
    400,
  );
});

Deno.test('logins', () => {
  assertEquals(parseLogin(basic('anna', 'a:b c')), {
    username: 'anna',
    password: 'a:b c',
  });
  assertEquals(parseLogin(basic('j\u00fcrgen', 'x')), {
    username: 'j\u00fcrgen',
    password: 'x',
  });
  // The same name in Latin-1.
  assertEquals(
    parseLogin(`basic ${btoa('j\u00fcrgen:x')}`)?.username,
    'j\u00fcrgen',
  );
  for (
    const header of [
      null,
      '',
      'Basic',
      'Basic %%%',
      'Bearer YTpi',
      'Basic YWI=',
      `Basic ${btoa(':x')}`,
    ]
  ) assertEquals(parseLogin(header), null, String(header));
});

Deno.test('a username that iOS percent-encoded', () => {
  assertEquals(plainUsername('anna%40example.org'), 'anna@example.org');
  assertEquals(plainUsername('100%'), '100%');
  assertEquals(plainUsername('a%FFb'), 'a%FFb');
});

Deno.test('two conditions together are never weaker than one of them', () => {
  assertEquals(bothConditions({ match: ['"a"'] }, { match: '*' }), {
    match: ['"a"'],
  });
  assertEquals(bothConditions({ match: '*' }, { match: ['"a"'] }), {
    match: ['"a"'],
  });
  assertEquals(
    bothConditions({ match: ['"a"', '"b"'] }, { match: ['"b"', '"c"'] }),
    { match: ['"b"'] },
  );
  assertEquals(bothConditions({ match: ['"a"'] }, { match: ['"b"'] }), {
    match: [],
  });
  assertEquals(
    bothConditions({ noneMatch: ['"a"'], token: 't' }, { noneMatch: ['"b"'] }),
    { noneMatch: ['"a"', '"b"'], token: 't' },
  );
  assertEquals(bothConditions({ noneMatch: ['"a"'] }, { noneMatch: '*' }), {
    noneMatch: '*',
  });
  assertEquals(bothConditions({}, {}), {});
});
