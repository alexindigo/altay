import { assertEquals, assertStringIncludes } from '@std/assert';
import {
  conditionOf,
  namesIn,
  type Part,
  partsOf,
  propfindBody,
  put,
  valueOf,
  withServer,
} from './harness.ts';
import { event, xml } from './samples.ts';

const HOME = '/dav/calendars/anna/';
const NOT_FOUND = 'HTTP/1.1 404 Not Found';

function byHref(parts: Part[]): Map<string, Part> {
  return new Map(parts.map((part) => [part.href, part]));
}

function privilegesOf(part: Part): string[] {
  return part.found.get('current-user-privilege-set')!.children.map((entry) => {
    const inner = typeof entry === 'string' ? null : entry.children[0];
    return typeof inner === 'object' && inner !== null ? inner.name : '';
  });
}

Deno.test('the home lists the calendars, and only calendars', async () => {
  await withServer(async ({ send }) => {
    const answer = await send('PROPFIND', HOME, {
      headers: { depth: '1' },
      body: propfindBody(
        'D:resourcetype',
        'D:displayname',
        'I:calendar-color',
        'I:calendar-order',
        'C:supported-calendar-component-set',
        'D:sync-token',
        'S:getctag',
      ),
    });
    const parts = byHref(partsOf(answer));
    assertEquals([...parts.keys()], [
      HOME,
      `${HOME}work/`,
      `${HOME}tasks/`,
      `${HOME}club/`,
    ]);
    const home = parts.get(HOME)!;
    assertEquals(namesIn(home, 'resourcetype'), ['collection']);
    assertEquals(home.other.get('sync-token'), NOT_FOUND);
    const work = parts.get(`${HOME}work/`)!;
    assertEquals(namesIn(work, 'resourcetype'), ['collection', 'calendar']);
    assertEquals(valueOf(work, 'displayname'), 'Work');
    assertEquals(valueOf(work, 'calendar-color'), '#FF2968FF');
    assertEquals(valueOf(work, 'calendar-order'), '2');
    assertEquals(valueOf(work, 'sync-token'), valueOf(work, 'getctag'));
    const tasks = parts.get(`${HOME}tasks/`)!;
    assertStringIncludes(answer.text, '<cal:comp name="VTODO"/>');
    assertEquals(tasks.other.get('calendar-color'), NOT_FOUND);
    const books = await send('PROPFIND', '/dav/contacts/anna/', {
      headers: { depth: '1' },
      body: propfindBody('D:resourcetype'),
    });
    const book = byHref(partsOf(books)).get('/dav/contacts/anna/people/')!;
    assertEquals(namesIn(book, 'resourcetype'), ['collection', 'addressbook']);
  });
});

Deno.test('unknown properties are named with 404, whatever the app prefers', async () => {
  await withServer(async ({ send }) => {
    const answer = await send('PROPFIND', `${HOME}work/`, {
      headers: { depth: '0', prefer: 'return=minimal', brief: 't' },
      body: propfindBody('S:push-transports', 'D:quota-used-bytes'),
    });
    const [part] = partsOf(answer);
    assertEquals(part.found.size, 0);
    assertEquals([...part.other], [
      ['push-transports', NOT_FOUND],
      ['quota-used-bytes', NOT_FOUND],
    ]);
    const empty = await send('PROPFIND', `${HOME}work/`, {
      headers: { depth: '0' },
      body: propfindBody(),
    });
    assertEquals(partsOf(empty)[0].status, 'HTTP/1.1 200 OK');
  });
});

Deno.test('privileges are spelled out, for reading and for a Facade', async () => {
  const writing = [
    'read',
    'write',
    'write-properties',
    'write-content',
    'bind',
    'unbind',
  ];
  for (const role of ['home', 'facade'] as const) {
    await withServer(async ({ send }) => {
      const answer = await send('PROPFIND', HOME, {
        headers: { depth: '1' },
        body: propfindBody('D:current-user-privilege-set'),
      });
      const parts = byHref(partsOf(answer));
      const at = (path: string) => privilegesOf(parts.get(path)!);
      assertEquals(at(HOME), role === 'home' ? writing : ['read']);
      assertEquals(at(`${HOME}work/`), writing);
      assertEquals(at(`${HOME}club/`), ['read']);
    }, { role });
  }
});

Deno.test('items with their type, length and ETag', async () => {
  await withServer(async (world) => {
    const body = event('caf\u00e9');
    const etag = await put(world, `${HOME}work/caf%C3%A9%20%40.ics`, body);
    const answer = await world.send('PROPFIND', `${HOME}work/`, {
      headers: { depth: '1' },
      body: propfindBody(
        'D:getetag',
        'D:getcontenttype',
        'D:getcontentlength',
        'D:resourcetype',
        'D:sync-token',
      ),
    });
    const [calendar, item, ...others] = partsOf(answer);
    assertEquals(others, []);
    assertEquals(calendar.other.get('getetag'), NOT_FOUND);
    assertEquals(item.href, `${HOME}work/caf%C3%A9%20%40.ics`);
    assertEquals(valueOf(item, 'getetag'), etag);
    assertEquals(
      valueOf(item, 'getcontenttype'),
      'text/calendar; charset=utf-8',
    );
    assertEquals(
      valueOf(item, 'getcontentlength'),
      String(new TextEncoder().encode(body).length),
    );
    assertEquals(namesIn(item, 'resourcetype'), []);
    assertEquals(item.found.has('resourcetype'), true);
  });
});

Deno.test('allprop, include and propname', async () => {
  await withServer(async ({ send }) => {
    const at = async (body?: string) =>
      partsOf(
        await send('PROPFIND', `${HOME}work/`, {
          headers: { depth: '0' },
          body,
        }),
      )[0];
    assertEquals([...(await at()).found.keys()], [
      'resourcetype',
      'displayname',
    ]);
    const more = await at(xml(
      'D:propfind',
      '<D:allprop/><D:include><S:getctag/><S:nothing/></D:include>',
    ));
    assertEquals([...more.found.keys()], [
      'resourcetype',
      'displayname',
      'getctag',
    ]);
    assertEquals([...more.other.keys()], ['nothing']);
    const names = await at(xml('D:propfind', '<D:propname/>'));
    assertEquals(names.found.has('supported-report-set'), true);
    assertEquals(valueOf(names, 'displayname'), '');
    assertEquals(names.found.has('calendar-description'), false);
  });
});

Deno.test('Depth: infinity is refused, and a missing slash is told', async () => {
  await withServer(async ({ send }) => {
    for (
      const headers of [{ depth: 'infinity' }, {}] as Record<string, string>[]
    ) {
      const answer = await send('PROPFIND', HOME, { headers });
      assertEquals(answer.status, 403);
      assertEquals(conditionOf(answer), 'propfind-finite-depth');
    }
    assertEquals(
      (await send('PROPFIND', HOME, { headers: { depth: '2' } })).status,
      400,
    );
    const answer = await send('PROPFIND', `${HOME}work`, {
      headers: { depth: '0' },
    });
    assertEquals(partsOf(answer)[0].href, `${HOME}work/`);
    assertEquals(answer.headers.get('content-location'), `${HOME}work/`);
  });
});

Deno.test('bodies that are not acceptable', async () => {
  await withServer(async ({ send }) => {
    const status = async (body: string) => {
      const answer = await send('PROPFIND', HOME, {
        headers: { depth: '0' },
        body,
      });
      return [answer.status, conditionOf(answer)];
    };
    assertEquals(await status('<D:propfind'), [400, null]);
    assertEquals(await status(xml('D:other', '')), [422, null]);
    assertEquals(await status(xml('D:propfind', '')), [422, null]);
    assertEquals(
      await status(
        '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>',
      ),
      [403, 'no-external-entities'],
    );
    assertEquals(await status(' '.repeat(3 * 1024 * 1024)), [413, null]);
  });
});

Deno.test('reports are listed where apps look for them', async () => {
  await withServer(async ({ send }) => {
    const at = async (path: string) =>
      (await send('PROPFIND', path, {
        headers: { depth: '0' },
        body: propfindBody('D:supported-report-set'),
      })).text;
    assertStringIncludes(await at(HOME), '<d:sync-collection/>');
    const calendar = await at(`${HOME}work/`);
    for (const name of ['calendar-query', 'calendar-multiget']) {
      assertStringIncludes(calendar, `<cal:${name}/>`);
    }
    assertStringIncludes(calendar, '<d:sync-collection/>');
    assertEquals(calendar.includes('free-busy-query'), false);
    const book = await at('/dav/contacts/anna/people/');
    assertStringIncludes(book, '<card:addressbook-query/>');
  });
});

Deno.test('address books offer vCard 3.0 only', async () => {
  await withServer(async ({ send }) => {
    const { text } = await send('PROPFIND', '/dav/contacts/anna/people/', {
      headers: { depth: '0' },
      body: propfindBody('A:supported-address-data'),
    });
    assertStringIncludes(
      text,
      '<card:address-data-type content-type="text/vcard" version="3.0"/>',
    );
    assertEquals(text.includes('4.0'), false);
  });
});

Deno.test('the way down from /dav/', async () => {
  await withServer(async ({ send }) => {
    const hrefs = async (path: string) =>
      partsOf(await send('PROPFIND', path, { headers: { depth: '1' } }))
        .map((part) => part.href);
    assertEquals(await hrefs('/dav/'), [
      '/dav/',
      '/dav/principals/',
      '/dav/calendars/',
      '/dav/contacts/',
    ]);
    assertEquals(await hrefs('/dav/principals/'), [
      '/dav/principals/',
      '/dav/principals/anna/',
    ]);
    assertEquals(await hrefs('/dav/contacts/'), [
      '/dav/contacts/',
      '/dav/contacts/anna/',
    ]);
  });
});
