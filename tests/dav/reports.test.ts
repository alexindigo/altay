import { assertEquals, assertStringIncludes } from '@std/assert';
import {
  type Answer,
  conditionOf,
  partsOf,
  put,
  valueOf,
  withServer,
  type World,
} from './harness.ts';
import { card, event, xml } from './samples.ts';
import { ZONE } from './zone.ts';

const WORK = '/dav/calendars/anna/work/';
const PEOPLE = '/dav/contacts/anna/people/';
const GONE = 'HTTP/1.1 404 Not Found';

function report(
  world: World,
  path: string,
  body: string,
  depth?: string,
): Promise<Answer> {
  return world.send('REPORT', path, {
    body,
    headers: depth === undefined ? {} : { depth },
  });
}

function resultOf(answer: Answer): [number, string | null] {
  return [answer.status, conditionOf(answer)];
}

function eventQuery(inside: string, props = '<D:getetag/>', more = ''): string {
  return xml(
    'C:calendar-query',
    `<D:prop>${props}</D:prop><C:filter><C:comp-filter name="VCALENDAR">` +
      `<C:comp-filter name="VEVENT">${inside}</C:comp-filter>` +
      `</C:comp-filter></C:filter>${more}`,
  );
}

function sync(token: string, props = '<D:getetag/>', more = ''): string {
  return xml(
    'D:sync-collection',
    `<D:sync-token>${token}</D:sync-token><D:sync-level>1</D:sync-level>` +
      `${more}<D:prop>${props}</D:prop>`,
  );
}

function tokenOf(answer: Answer): string {
  return /<d:sync-token>([^<]+)</.exec(answer.text)![1];
}

Deno.test('calendar-query by time, with any Depth', async () => {
  await withServer(async (world) => {
    await put(world, `${WORK}old.ics`, event('old', '20250101T100000Z'));
    const etag = await put(world, `${WORK}new.ics`, event('new'));
    const body = eventQuery('<C:time-range start="20260101T000000Z"/>');
    for (const depth of ['1', '0', 'infinity', undefined]) {
      const parts = partsOf(await report(world, WORK, body, depth));
      assertEquals(parts.map((part) => part.href), [`${WORK}new.ics`]);
      assertEquals(valueOf(parts[0], 'getetag'), etag);
    }
    const one = await report(world, `${WORK}old.ics`, eventQuery(''));
    assertEquals(partsOf(one).map((part) => part.href), [`${WORK}old.ics`]);
  });
});

Deno.test('calendar-query gives whole items, or expands them', async () => {
  await withServer(async (world) => {
    const body = event('a', undefined, ' <&> \u000b\u00fc');
    await put(world, `${WORK}a.ics`, body);
    const whole = await report(
      world,
      WORK,
      eventQuery(
        '',
        '<C:calendar-data><C:comp name="VCALENDAR"/></C:calendar-data>',
      ),
    );
    assertEquals(
      valueOf(partsOf(whole)[0], 'calendar-data'),
      body.replaceAll('\r\n', '\n').replace('\u000b', ''),
    );
    const range = 'start="20260101T000000Z" end="20260201T000000Z"';
    const expanded = await report(
      world,
      WORK,
      eventQuery('', `<C:calendar-data><C:expand ${range}/></C:calendar-data>`),
    );
    assertStringIncludes(
      expanded.text,
      `X-EXPANDED:${Date.UTC(2026, 0, 1)}-${Date.UTC(2026, 1, 1)}`,
    );
    const open = await report(
      world,
      WORK,
      eventQuery('', '<C:calendar-data><C:expand/></C:calendar-data>'),
    );
    assertEquals(open.status, 400);
  });
});

Deno.test('the time zone of a query: given, stored or none', async () => {
  await withServer(async (world) => {
    await put(world, `${WORK}a.ics`, event('a'));
    await report(world, WORK, eventQuery(''));
    assertEquals(world.content.timezone, null);
    await world.send('PROPPATCH', WORK, {
      body: xml(
        'D:propertyupdate',
        `<D:set><D:prop><C:calendar-timezone>${ZONE}</C:calendar-timezone>` +
          '</D:prop></D:set>',
      ),
    });
    await report(world, WORK, eventQuery(''));
    assertEquals(world.content.timezone, ZONE.replaceAll('\r\n', '\n'));
    const other = ZONE.replace('Vienna', 'Paris');
    const given = (text: string) =>
      report(
        world,
        WORK,
        eventQuery('', '', `<C:timezone>${text}</C:timezone>`),
      );
    await given(other);
    assertEquals(world.content.timezone?.includes('Paris'), true);
    assertEquals(resultOf(await given('x')), [403, 'valid-calendar-data']);
  });
});

Deno.test('queries that cannot be answered', async () => {
  await withServer(async (world) => {
    const at = async (path: string, body: string) =>
      resultOf(await report(world, path, body, '1'));
    assertEquals(await at(WORK, xml('C:calendar-query', '')), [
      403,
      'valid-filter',
    ]);
    assertEquals(
      await at(
        WORK,
        eventQuery('', '<C:calendar-data content-type="application/json"/>'),
      ),
      [403, 'supported-calendar-data'],
    );
    const unsupported: [number, string] = [403, 'supported-report'];
    assertEquals(await at(PEOPLE, eventQuery('')), unsupported);
    assertEquals(await at('/dav/calendars/anna/', eventQuery('')), unsupported);
    assertEquals(await at('/dav/calendars/anna/', sync('')), unsupported);
    assertEquals(await at(WORK, xml('C:free-busy-query', '')), unsupported);
    assertEquals(await at(WORK, ''), [400, null]);
    assertEquals(await at('/dav/calendars/anna/none/', sync('')), [404, null]);
  });
});

Deno.test('addressbook-query, also with a limit', async () => {
  await withServer(async (world) => {
    for (const name of ['Ada', 'Adam', 'Eve']) {
      await put(world, `${PEOPLE}${name}.vcf`, card(name, name));
    }
    const query = (limit: string) =>
      report(
        world,
        PEOPLE,
        xml(
          'A:addressbook-query',
          '<D:prop><D:getetag/><A:address-data/></D:prop><A:filter>' +
            '<A:prop-filter name="FN"><A:text-match match-type="starts-with">' +
            `ada</A:text-match></A:prop-filter></A:filter>${limit}`,
        ),
        '1',
      );
    const all = partsOf(await query(''));
    assertEquals(all.map((part) => part.href), [
      `${PEOPLE}Ada.vcf`,
      `${PEOPLE}Adam.vcf`,
    ]);
    assertStringIncludes(valueOf(all[0], 'address-data')!, 'FN:Ada\n');
    const limited = (count: number | string) =>
      `<A:limit><A:nresults>${count}</A:nresults></A:limit>`;
    const [note, ...some] = partsOf(await query(limited(1)));
    assertEquals([note.href, note.status], [
      PEOPLE,
      'HTTP/1.1 507 Insufficient Storage',
    ]);
    assertEquals(some.length, 1);
    assertEquals(partsOf(await query(limited(2))).length, 2);
    // Digits are all that RFC 6352, section 10.6.1, asks for.
    assertEquals(
      partsOf(await query(limited(0))).map((part) => [part.href, part.status]),
      [[PEOPLE, 'HTTP/1.1 507 Insufficient Storage']],
    );
    for (const count of [4294967295, '9'.repeat(400)]) {
      assertEquals(partsOf(await query(limited(count))).length, 2);
    }
    for (const count of ['', '-1', '1.5', 'x']) {
      assertEquals((await query(limited(count))).status, 400, count);
    }
  });
});

Deno.test('multiget finds names in any encoding and tells what is missing', async () => {
  await withServer(async (world) => {
    await put(world, `${WORK}a%40b.ics`, event('a'));
    const hrefs = [
      `${WORK}a@b.ics`,
      `${WORK}a%40b.ics`,
      `${world.origin}${WORK}a%40b.ics`,
      `${WORK}none.ics`,
      '/dav/calendars/ben/club/a.ics',
      '/dav/calendars/anna/tasks/a%40b.ics',
      'mailto:a@b',
    ];
    const body = xml(
      'C:calendar-multiget',
      '<D:prop><D:getetag/><C:calendar-data/><C:schedule-tag/></D:prop>' +
        hrefs.map((href) => `<D:href>${href}</D:href>`).join(''),
    );
    const parts = partsOf(await report(world, WORK, body));
    assertEquals(parts.map((part) => part.href), hrefs);
    assertEquals(parts.map((part) => part.status), [
      null,
      null,
      null,
      GONE,
      GONE,
      GONE,
      GONE,
    ]);
    assertStringIncludes(valueOf(parts[0], 'calendar-data')!, 'UID:a\n');
    assertEquals([...parts[0].other], [['schedule-tag', GONE]]);
    assertEquals(parts[3].found.size + parts[3].other.size, 0);
    const empty = await report(world, WORK, xml('C:calendar-multiget', ''));
    assertEquals(empty.status, 400);
  });
});

Deno.test('500 contacts in one multiget', async () => {
  await withServer(async (world) => {
    const hrefs = Array.from({ length: 500 }, (_, at) => `${PEOPLE}${at}.vcf`);
    for (const [at, href] of hrefs.entries()) {
      if (at % 50 === 0) await put(world, href, card(`u${at}`, `Name ${at}`));
    }
    const answer = await report(
      world,
      PEOPLE,
      xml(
        'A:addressbook-multiget',
        '<D:prop><D:getetag/><A:address-data content-type="text/vcard" ' +
          'version="4.0"/></D:prop>' +
          hrefs.map((href) => `<D:href>${href}</D:href>`).join(''),
      ),
    );
    const parts = partsOf(answer);
    assertEquals(parts.length, 500);
    assertEquals(parts.filter((part) => part.status === null).length, 10);
  });
});

Deno.test('sync-collection from nothing, then changes, whatever the Depth', async () => {
  await withServer(async (world) => {
    await put(world, `${WORK}a.ics`, event('a'));
    await put(world, `${WORK}b.ics`, event('b'));
    await put(world, `${WORK}c.ics`, event('c'));
    await world.send('DELETE', `${WORK}c.ics`);
    for (const depth of ['0', '1', undefined]) {
      const first = await report(world, WORK, sync(''), depth);
      assertEquals(partsOf(first).map((part) => [part.href, part.status]), [
        [`${WORK}a.ics`, null],
        [`${WORK}b.ics`, null],
      ]);
    }
    const first = await report(world, WORK, sync(''));
    const etag = await put(world, `${WORK}a.ics`, event('a'));
    await world.send('DELETE', `${WORK}b.ics`);
    const next = await report(world, WORK, sync(tokenOf(first)), '1');
    const [changed, removed, ...others] = partsOf(next);
    assertEquals(others, []);
    assertEquals([changed.href, valueOf(changed, 'getetag')], [
      `${WORK}a.ics`,
      etag,
    ]);
    assertEquals([removed.href, removed.status], [`${WORK}b.ics`, GONE]);
    assertEquals(removed.found.size + removed.other.size, 0);
    const last = await report(world, WORK, sync(tokenOf(next)));
    assertEquals(partsOf(last), []);
    assertEquals(tokenOf(last), tokenOf(next));
  });
});

Deno.test('sync-collection leaves the content to a multiget', async () => {
  await withServer(async (world) => {
    await put(world, `${PEOPLE}a.vcf`, card('a', 'A'));
    const answer = await report(
      world,
      PEOPLE,
      sync('', '<D:getetag/><D:getcontentlength/><A:address-data/>'),
    );
    const [part] = partsOf(answer);
    assertEquals([...part.found.keys()], ['getetag', 'getcontentlength']);
    assertEquals([...part.other], [['address-data', GONE]]);
  });
});

Deno.test('refused sync requests', async () => {
  await withServer(async (world) => {
    const old = tokenOf(await report(world, WORK, sync('')));
    const refused: [number, string] = [403, 'valid-sync-token'];
    for (const token of ['x', 'http://example.org/1', `${old}9`]) {
      assertEquals(resultOf(await report(world, WORK, sync(token))), refused);
    }
    world.vault.newView();
    assertEquals(resultOf(await report(world, WORK, sync(old))), refused);
    await put(world, `${WORK}a.ics`, event('a'));
    await put(world, `${WORK}b.ics`, event('b'));
    const limit = '<D:limit><D:nresults>1</D:nresults></D:limit>';
    assertEquals(
      resultOf(await report(world, WORK, sync('', '<D:getetag/>', limit))),
      [507, 'number-of-matches-within-limits'],
    );
  });
});

Deno.test('a node that is behind answers 503 and never 404 or an old list', async () => {
  await withServer(async (world) => {
    const { send, vault } = world;
    await put(world, `${WORK}a.ics`, event('a'));
    const now = tokenOf(await report(world, WORK, sync('')));
    const newer = now.replace(/\d+$/, (seq) => String(Number(seq) + 1));
    vault.setBehind(59.5);
    const wait = (answer: Answer) => {
      assertEquals(answer.status, 503);
      assertEquals(answer.headers.get('retry-after'), '60');
    };
    const unknown = '/dav/calendars/anna/other/';
    for (const method of ['PROPFIND', 'GET', 'PUT', 'DELETE']) {
      const path = method === 'PROPFIND' ? unknown : `${unknown}a.ics`;
      wait(await send(method, path, { headers: { depth: '0' } }));
    }
    assertEquals((await report(world, WORK, sync(now))).status, 207);
    wait(await report(world, WORK, sync(newer)));
    // GNOME asks again without a token, and would delete what is not listed.
    wait(await report(world, WORK, eventQuery('')));
    wait(await report(world, WORK, sync('')));
    wait(await send('PROPFIND', WORK, { headers: { depth: '1' } }));
    // Edits go on.
    await put(world, `${WORK}b.ics`, event('b'));
    assertEquals((await send('DELETE', `${WORK}a.ics`)).status, 204);
    vault.setBehind(null);
    assertEquals((await report(world, WORK, eventQuery(''))).status, 207);
    assertEquals(
      (await send('PROPFIND', unknown, { headers: { depth: '0' } })).status,
      404,
    );
  });
});

Deno.test('searching for people finds only the own name', async () => {
  await withServer(async (world) => {
    const set = await report(
      world,
      '/dav/principals/',
      xml('D:principal-search-property-set', ''),
    );
    assertEquals([set.status, set.xml?.name], [
      200,
      'principal-search-property-set',
    ]);
    const search = async (
      path: string,
      text: string,
      more = '',
      attributes = '',
    ) =>
      partsOf(
        await report(
          world,
          path,
          xml(
            'D:principal-property-search',
            '<D:property-search><D:prop><D:displayname/></D:prop>' +
              `<D:match>${text}</D:match></D:property-search>${more}` +
              '<D:prop><D:displayname/></D:prop>',
            attributes,
          ),
        ),
      ).map((part) => part.href);
    const unknown = '<D:property-search><D:prop><S:first-name/></D:prop>' +
      '<D:match>nn</D:match></D:property-search>';
    const own = ['/dav/principals/anna/'];
    assertEquals(await search('/dav/principals/', 'NN'), own);
    assertEquals(await search('/dav/principals/', 'ben'), []);
    assertEquals(await search('/dav/calendars/anna/', 'nn'), []);
    assertEquals(
      await search(
        '/dav/calendars/anna/',
        'nn',
        '<D:apply-to-principal-collection-set/>',
      ),
      own,
    );
    assertEquals(await search('/dav/principals/', 'nn', unknown), []);
    assertEquals(
      await search('/dav/principals/', 'nn', unknown, ' test="anyof"'),
      own,
    );
  });
});

Deno.test('expand-property puts answers in the place of links', async () => {
  await withServer(async (world) => {
    const answer = await report(
      world,
      '/dav/principals/anna/',
      xml(
        'D:expand-property',
        '<D:property name="calendar-home-set" ' +
          'namespace="urn:ietf:params:xml:ns:caldav">' +
          '<D:property name="displayname"/><D:property name="nothing"/>' +
          '</D:property><D:property name="calendar-proxy-read-for" ' +
          'namespace="http://calendarserver.org/ns/"/>',
      ),
    );
    const [part] = partsOf(answer);
    assertEquals([...part.other.keys()], ['calendar-proxy-read-for']);
    assertStringIncludes(
      answer.text,
      '<cal:calendar-home-set><d:response>' +
        '<d:href>/dav/calendars/anna/</d:href><d:propstat><d:prop>' +
        '<d:displayname>Calendars</d:displayname></d:prop>' +
        '<d:status>HTTP/1.1 200 OK</d:status></d:propstat>',
    );
    const deep = '<D:property name="owner">'.repeat(6) +
      '</D:property>'.repeat(6);
    assertEquals(
      (await report(
        world,
        '/dav/principals/anna/',
        xml('D:expand-property', deep),
      )).status,
      400,
    );
  });
});

Deno.test('an event with too many dates to expand', async () => {
  await withServer(async (world) => {
    await put(world, `${WORK}a.ics`, event('a', undefined, ' TOO-MANY'));
    const range = 'start="20260101T000000Z" end="20260201T000000Z"';
    const data = `<C:calendar-data><C:expand ${range}/></C:calendar-data>`;
    assertEquals(resultOf(await report(world, WORK, eventQuery('', data))), [
      403,
      'max-instances',
    ]);
  });
});
