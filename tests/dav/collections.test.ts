import { assertEquals, assertStringIncludes } from '@std/assert';
import {
  type Answer,
  conditionOf,
  partsOf,
  propfindBody,
  put,
  readPart,
  valueOf,
  withServer,
  type World,
} from './harness.ts';
import { event, xml } from './samples.ts';
import { ZONE } from './zone.ts';

const HOME = '/dav/calendars/anna/';
const BOOKS = '/dav/contacts/anna/';

function resultOf(answer: Answer): [number, string | null] {
  return [answer.status, conditionOf(answer)];
}

function set(inner: string): string {
  return `<D:set><D:prop>${inner}</D:prop></D:set>`;
}

const NAMES = [
  'D:displayname',
  'I:calendar-color',
  'I:calendar-order',
  'C:calendar-description',
  'C:calendar-timezone',
];

async function propsOf(
  world: World,
  path: string,
): Promise<(string | null)[]> {
  const answer = await world.send('PROPFIND', path, {
    headers: { depth: '0' },
    body: propfindBody(...NAMES),
  });
  const [part] = partsOf(answer);
  return NAMES.map((name) => valueOf(part, name.slice(2)));
}

const BOOK = set(
  '<D:resourcetype><D:collection/><A:addressbook/></D:resourcetype>' +
    '<D:displayname>Club</D:displayname>' +
    '<A:addressbook-description>All</A:addressbook-description>',
);

Deno.test('MKCALENDAR with all properties, under an upper case name', async () => {
  await withServer(async (world) => {
    const path = `${HOME}C7D1E705-0E0B-4C5D-A399-A3763EA77E45/`;
    const answer = await world.send('MKCALENDAR', path, {
      body: xml(
        'C:mkcalendar',
        set(
          '<D:displayname>Garden</D:displayname>' +
            '<I:calendar-color symbolic-color="custom">#1BADF8</I:calendar-color>' +
            '<I:calendar-order>3</I:calendar-order>' +
            '<C:calendar-description>Trees</C:calendar-description>' +
            `<C:calendar-timezone>${ZONE}</C:calendar-timezone>` +
            '<C:supported-calendar-component-set><C:comp name="VEVENT"/>' +
            '</C:supported-calendar-component-set>',
        ),
      ),
    });
    assertEquals(resultOf(answer), [201, null]);
    assertEquals(answer.headers.get('cache-control'), 'no-cache');
    const expected = [
      'Garden',
      '#1BADF8',
      '3',
      'Trees',
      ZONE.replaceAll('\r\n', '\n'),
    ];
    assertEquals(await propsOf(world, path), expected);
    assertEquals(await propsOf(world, path.toLowerCase()), expected);
  });
});

Deno.test('MKCALENDAR without a body, and where it is refused', async () => {
  await withServer(async ({ send }) => {
    const at = async (path: string, body?: string) =>
      resultOf(await send('MKCALENDAR', path, { body }));
    assertEquals(await at(`${HOME}plain/`), [201, null]);
    assertEquals(await at(`${HOME}plain/`), [403, 'resource-must-be-null']);
    assertEquals(await at(HOME), [403, 'resource-must-be-null']);
    const wrong: [number, string] = [403, 'calendar-collection-location-ok'];
    assertEquals(await at(`${BOOKS}plain/`), wrong);
    assertEquals(await at(`${HOME}a%20b/`), wrong);
    assertEquals(await at(`${HOME}work/inside`), wrong);
    assertEquals(await at(`${HOME}none/inside`), [409, null]);
    assertEquals(await at('/dav/calendars/ben/new/'), [404, null]);
    assertEquals(await at(`${HOME}x/`, xml('D:other', '')), [415, null]);
    const type = (inner: string) =>
      xml(
        'C:mkcalendar',
        set(`<D:resourcetype><D:collection/>${inner}</D:resourcetype>`),
      );
    assertEquals(await at(`${HOME}x/`, type('<S:subscribed/>')), [
      403,
      'valid-resourcetype',
    ]);
    // DAVx5 names the type that the method makes anyway.
    assertEquals(await at(`${HOME}x/`, type('<C:calendar/>')), [201, null]);
  });
});

Deno.test('MKCALENDAR with one wrong property makes nothing', async () => {
  await withServer(async ({ send }) => {
    const answer = await send('MKCALENDAR', `${HOME}new/`, {
      body: xml(
        'C:mkcalendar',
        set(
          '<D:displayname>New</D:displayname>' +
            '<C:calendar-timezone>x</C:calendar-timezone>',
        ),
      ),
    });
    assertEquals(answer.status, 207);
    assertEquals([...partsOf(answer)[0].other], [
      ['displayname', 'HTTP/1.1 424 Failed Dependency'],
      ['calendar-timezone', 'HTTP/1.1 403 Forbidden'],
    ]);
    assertStringIncludes(answer.text, '<d:error><cal:valid-calendar-data/>');
    const after = await send('PROPFIND', `${HOME}new/`, {
      headers: { depth: '0' },
    });
    assertEquals(after.status, 404);
  });
});

Deno.test('MKCOL makes address books and calendars', async () => {
  await withServer(async ({ send }) => {
    const at = (path: string, body?: string) => send('MKCOL', path, { body });
    const made = await at(`${BOOKS}friends/`, xml('D:mkcol', BOOK));
    assertEquals(made.status, 201);
    const answer = await send('PROPFIND', `${BOOKS}friends/`, {
      headers: { depth: '0' },
      body: propfindBody('D:displayname', 'A:addressbook-description'),
    });
    const [part] = partsOf(answer);
    assertEquals(valueOf(part, 'displayname'), 'Club');
    assertEquals(valueOf(part, 'addressbook-description'), 'All');
    const again = await at(`${BOOKS}friends/`, xml('D:mkcol', BOOK));
    assertEquals(again.status, 405);
    // `club` is a calendar.
    assertEquals(
      resultOf(await at(`${BOOKS}club/`, xml('D:mkcol', BOOK))),
      [403, 'addressbook-collection-location-ok'],
    );
    assertEquals(
      resultOf(await at(`${HOME}club2/`, xml('D:mkcol', BOOK))),
      [403, 'addressbook-collection-location-ok'],
    );
    assertEquals(resultOf(await at(`${BOOKS}plain/`)), [
      403,
      'valid-resourcetype',
    ]);
    const calendar = BOOK.replace('<A:addressbook/>', '<C:calendar/>')
      .replace(/<A:.*<\/A:[^>]*>/, '');
    assertEquals(
      (await at(`${HOME}other/`, xml('D:mkcol', calendar))).status,
      201,
    );
  });
});

Deno.test('MKCOL of an unknown type names the property', async () => {
  await withServer(async ({ send }) => {
    const answer = await send('MKCOL', `${BOOKS}x/`, {
      body: xml('D:mkcol', BOOK.replace('A:addressbook/', 'S:special/')),
    });
    assertEquals([answer.status, answer.xml?.name], [403, 'mkcol-response']);
    const root = { ...answer.xml!, name: 'response' };
    root.children = [
      { ns: 'DAV:', name: 'href', attrs: {}, children: ['x'] },
      ...root.children,
    ];
    assertEquals([...readPart(root).other], [
      ['resourcetype', 'HTTP/1.1 403 Forbidden'],
      ['displayname', 'HTTP/1.1 424 Failed Dependency'],
      ['addressbook-description', 'HTTP/1.1 424 Failed Dependency'],
    ]);
    assertStringIncludes(answer.text, '<d:error><d:valid-resourcetype/>');
  });
});

Deno.test('a Facade makes no collections', async () => {
  await withServer(async ({ send }) => {
    const refused: [number, string] = [403, 'needs-home'];
    assertEquals(resultOf(await send('MKCALENDAR', `${HOME}new/`)), refused);
    assertEquals(
      resultOf(
        await send('MKCOL', `${BOOKS}new/`, { body: xml('D:mkcol', BOOK) }),
      ),
      refused,
    );
  }, { role: 'facade' });
});

Deno.test('PROPPATCH changes, removes and moves the token on', async () => {
  await withServer(async (world) => {
    const path = `${HOME}work/`;
    const token = async () =>
      valueOf(
        partsOf(
          await world.send('PROPFIND', path, {
            headers: { depth: '0' },
            body: propfindBody('S:getctag'),
          }),
        )[0],
        'getctag',
      );
    const before = await token();
    const answer = await world.send('PROPPATCH', path, {
      body: xml(
        'D:propertyupdate',
        set(
          '<D:displayname>  Job &amp; more </D:displayname>' +
            '<I:calendar-color symbolic-color="orange">#FD8208FF' +
            '</I:calendar-color>',
        ) + '<D:remove><D:prop><I:calendar-order/></D:prop></D:remove>',
      ),
    });
    const [part] = partsOf(answer);
    assertEquals(part.href, path);
    assertEquals([...part.found.keys()], [
      'displayname',
      'calendar-color',
      'calendar-order',
    ]);
    assertEquals(valueOf(part, 'displayname'), '');
    assertEquals(await propsOf(world, path), [
      '  Job & more ',
      '#FD8208FF',
      null,
      null,
      null,
    ]);
    assertEquals(await token() === before, false);
  });
});

Deno.test('PROPPATCH that fails changes nothing', async () => {
  await withServer(async (world) => {
    const path = `${HOME}work/`;
    const before = await propsOf(world, path);
    const answer = await world.send('PROPPATCH', path, {
      body: xml(
        'D:propertyupdate',
        set('<D:displayname>X</D:displayname><D:getetag>1</D:getetag>'),
      ),
    });
    assertEquals([...partsOf(answer)[0].other], [
      ['displayname', 'HTTP/1.1 424 Failed Dependency'],
      ['getetag', 'HTTP/1.1 403 Forbidden'],
    ]);
    assertStringIncludes(answer.text, '<d:cannot-modify-protected-property/>');
    assertEquals(await propsOf(world, path), before);
  });
});

Deno.test('PROPPATCH elsewhere gives a status for each property', async () => {
  await withServer(async (world) => {
    const body = xml(
      'D:propertyupdate',
      set('<C:default-alarm-vevent-date>x</C:default-alarm-vevent-date>'),
    );
    for (const path of [HOME, '/dav/principals/anna/', `${HOME}work/`]) {
      const answer = await world.send('PROPPATCH', path, { body });
      assertEquals([...partsOf(answer)[0].other], [
        ['default-alarm-vevent-date', 'HTTP/1.1 403 Forbidden'],
      ], path);
    }
    const club = await world.send('PROPPATCH', `${HOME}club/`, { body });
    assertEquals(resultOf(club), [403, 'need-privileges']);
    const status = async (text?: string) =>
      (await world.send('PROPPATCH', HOME, { body: text })).status;
    assertEquals(await status(), 400);
    assertEquals(await status(xml('D:propertyupdate', '')), 422);
    world.vault.setFull(true);
    const full = await world.send('PROPPATCH', `${HOME}work/`, {
      body: xml('D:propertyupdate', set('<D:displayname>X</D:displayname>')),
    });
    assertEquals(full.status, 507);
  });
});

Deno.test('the last of several types counts', async () => {
  await withServer(async ({ send }) => {
    const type = (name: string) =>
      set(`<D:resourcetype><D:collection/><${name}/></D:resourcetype>`);
    const at = async (path: string, ...types: string[]) =>
      (await send('MKCOL', path, {
        body: xml('D:mkcol', types.map(type).join('')),
      })).status;
    assertEquals(await at(`${HOME}a/`, 'C:calendar', 'C:calendar'), 201);
    assertEquals(await at(`${HOME}b/`, 'S:special', 'C:calendar'), 201);
    assertEquals(await at(`${HOME}c/`, 'C:calendar', 'S:special'), 403);
  });
});

Deno.test('removing what is not there is no error, also on an item', async () => {
  await withServer(async (world) => {
    const item = `${HOME}work/a.ics`;
    await put(world, item, event('a'));
    const remove = '<D:remove><D:prop><S:nothing/></D:prop></D:remove>';
    for (const path of [item, HOME, `${HOME}work/`]) {
      const answer = await world.send('PROPPATCH', path, {
        body: xml('D:propertyupdate', remove),
      });
      assertEquals([...partsOf(answer)[0].found.keys()], ['nothing'], path);
      const mixed = await world.send('PROPPATCH', path, {
        body: xml('D:propertyupdate', remove + set('<D:getetag>x</D:getetag>')),
      });
      assertEquals([...partsOf(mixed)[0].other], [
        ['nothing', 'HTTP/1.1 424 Failed Dependency'],
        ['getetag', 'HTTP/1.1 403 Forbidden'],
      ], path);
    }
  });
});

Deno.test('the placeholder of iOS for its task list becomes a name', async () => {
  await withServer(async (world) => {
    const nameAt = async (path: string) => (await propsOf(world, path))[0];
    const named = (name: string) =>
      set(`<D:displayname>${name}</D:displayname>`);
    const make = async (path: string, name: string) => {
      const body = xml('C:mkcalendar', named(name));
      assertEquals(resultOf(await world.send('MKCALENDAR', path, { body })), [
        201,
        null,
      ]);
      return await nameAt(path);
    };
    assertEquals(
      await make(`${HOME}ios/`, 'DEFAULT_TASK_CALENDAR_NAME'),
      'Reminders',
    );
    const others = [
      'default_task_calendar_name',
      'DEFAULT_TASK_CALENDAR_NAME 2',
      'DEFAULT_CALENDAR_NAME',
      'Reminders',
    ];
    for (const [index, name] of others.entries()) {
      assertEquals(await make(`${HOME}other-${index}/`, name), name);
    }
    const rename = async (name: string) => {
      await world.send('PROPPATCH', `${HOME}other-0/`, {
        body: xml('D:propertyupdate', named(name)),
      });
      return await nameAt(`${HOME}other-0/`);
    };
    assertEquals(await rename('DEFAULT_TASK_CALENDAR_NAME'), 'Reminders');
    assertEquals(await rename('Chores'), 'Chores');
  });
});
