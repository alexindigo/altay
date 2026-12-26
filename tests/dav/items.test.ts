import { assertEquals } from '@std/assert';
import { MAX_ITEM_BYTES } from '#altay/contract/vault.ts';
import { createDav } from '#altay/dav/app.ts';
import { SmallContent } from './small-content.ts';
import {
  type Answer,
  conditionOf,
  ICS,
  put,
  VCF,
  withServer,
} from './harness.ts';
import { basic, card, event, family, PASSWORD, task, xml } from './samples.ts';

const WORK = '/dav/calendars/anna/work/';

function resultOf(answer: Answer): [number, string | null] {
  return [answer.status, conditionOf(answer)];
}

Deno.test('an event is created, read, changed and deleted', async () => {
  await withServer(async ({ send }) => {
    const path = `${WORK}one.ics`;
    const body = '\ufeff'.slice(1) +
      event('one', undefined, ' \u00fc\u{1f600}');
    const created = await send('PUT', path, {
      body,
      headers: { ...ICS, 'if-none-match': '*' },
    });
    assertEquals(created.status, 201);
    const etag = created.headers.get('etag')!;
    const read = await send('GET', path, {
      headers: { 'accept-encoding': 'gzip, br' },
    });
    assertEquals(read.status, 200);
    assertEquals(read.text, body);
    assertEquals(read.headers.get('etag'), etag);
    assertEquals(
      read.headers.get('content-type'),
      'text/calendar; charset=utf-8',
    );
    const head = await send('HEAD', path);
    assertEquals([head.status, head.text], [200, '']);
    assertEquals(head.headers.get('etag'), etag);
    assertEquals(
      head.headers.get('content-length'),
      String(new TextEncoder().encode(body).length),
    );
    const again = await send('GET', path, {
      headers: { 'if-none-match': `W/${etag}` },
    });
    assertEquals([again.status, again.text], [304, '']);
    const changed = await send('PUT', path, {
      body: event('one', '20260106T100000Z'),
      headers: { ...ICS, 'if-match': etag },
    });
    assertEquals(changed.status, 204);
    const next = changed.headers.get('etag')!;
    assertEquals(next === etag, false);
    const late = await send('DELETE', path, { headers: { 'if-match': etag } });
    assertEquals(late.status, 412);
    const gone = await send('DELETE', path, { headers: { 'if-match': next } });
    assertEquals(gone.status, 204);
    for (const method of ['GET', 'HEAD', 'DELETE']) {
      assertEquals((await send(method, path)).status, 404);
    }
  });
});

Deno.test('conditions on PUT', async () => {
  await withServer(async (world) => {
    const { send } = world;
    const path = `${WORK}one.ics`;
    const etag = await put(world, path, event('one'));
    const status = async (headers: Record<string, string>) =>
      (await send('PUT', path, {
        body: event('one'),
        headers: { ...ICS, ...headers },
      })).status;
    assertEquals(await status({ 'if-none-match': '*' }), 412);
    assertEquals(await status({ 'if-match': `W/${etag}` }), 412);
    assertEquals(await status({ 'if-match': 'broken' }), 400);
    assertEquals(await status({ 'if-match': `"x.0", ${etag}` }), 204);
    assertEquals(await status({ 'if-match': etag }), 412);
    assertEquals(await status({ 'if-match': '*' }), 204);
    assertEquals(await status({}), 204);
    const other = await send('PUT', `${WORK}two.ics`, {
      body: event('two'),
      headers: { ...ICS, 'if-match': '*' },
    });
    assertEquals(other.status, 412);
  });
});

Deno.test('a version that only the other node has is accepted as the base', async () => {
  await withServer(async ({ send }) => {
    const answer = await send('PUT', `${WORK}far.ics`, {
      body: event('far'),
      headers: { ...ICS, 'if-match': `"${'z'.repeat(1248)}"` },
    });
    assertEquals(answer.status, 201);
  });
});

Deno.test('a UID is used once in a calendar, and does not change', async () => {
  await withServer(async (world) => {
    const { send } = world;
    await put(world, `${WORK}a%20b.ics`, event('one'));
    const twice = await send('PUT', `${WORK}two.ics`, {
      body: event('one'),
      headers: ICS,
    });
    assertEquals(resultOf(twice), [409, 'no-uid-conflict']);
    assertEquals(twice.text.includes(`<d:href>${WORK}a%20b.ics<`), true);
    const changed = await send('PUT', `${WORK}a%20b.ics`, {
      body: event('other'),
      headers: ICS,
    });
    assertEquals(resultOf(changed), [409, 'no-uid-conflict']);
    const people = '/dav/contacts/anna/people/';
    await put(world, `${people}a.vcf`, card('one', 'A'));
    const contact = await send('PUT', `${people}b.vcf`, {
      body: card('one', 'B'),
      headers: VCF,
    });
    assertEquals(resultOf(contact), [409, 'no-uid-conflict']);
    assertEquals(contact.xml!.children.length, 1);
  });
});

Deno.test('content that does not fit', async () => {
  await withServer(async ({ send }) => {
    const at = async (
      path: string,
      body: string | Uint8Array<ArrayBuffer>,
      type: string | null,
    ) =>
      resultOf(
        await send('PUT', path, {
          body: typeof body === 'string'
            ? new TextEncoder().encode(body)
            : body,
          headers: type === null ? {} : { 'content-type': type },
        }),
      );
    const people = '/dav/contacts/anna/people/x.vcf';
    const path = `${WORK}x.ics`;
    const calendar = 'text/calendar';
    assertEquals(await at(path, 'x', calendar), [403, 'valid-calendar-data']);
    assertEquals(await at(people, 'x', 'text/vcard'), [
      403,
      'valid-address-data',
    ]);
    assertEquals(await at(path, new Uint8Array([0xff]), calendar), [
      403,
      'valid-calendar-data',
    ]);
    assertEquals(await at(path, event('x'), 'text/plain'), [
      403,
      'supported-calendar-data',
    ]);
    assertEquals(await at(path, event('x'), `${calendar}; charset=latin1`), [
      403,
      'supported-calendar-data',
    ]);
    assertEquals(await at(path, card('x', 'X'), calendar), [
      403,
      'supported-calendar-data',
    ]);
    assertEquals(await at(people, event('x'), 'text/vcard'), [
      403,
      'supported-address-data',
    ]);
    assertEquals(
      await at('/dav/calendars/anna/tasks/x.ics', event('x'), null),
      [
        403,
        'supported-calendar-component',
      ],
    );
    assertEquals(await at(path, event('x'), null), [201, null]);
    assertEquals(await at(people, card('x', 'X'), 'text/x-vcard'), [201, null]);
  });
});

Deno.test('the largest item, and one byte more', async () => {
  await withServer(async ({ send }) => {
    const empty = event('big');
    const fill = (size: number) =>
      event('big', undefined, 'x'.repeat(size - empty.length));
    const fits = await send('PUT', `${WORK}big.ics`, {
      body: fill(MAX_ITEM_BYTES),
      headers: ICS,
    });
    assertEquals(fits.status, 201);
    const large = await send('PUT', `${WORK}big.ics`, {
      body: fill(MAX_ITEM_BYTES + 1),
      headers: ICS,
    });
    assertEquals(resultOf(large), [403, 'max-resource-size']);
    const contact = await send('PUT', '/dav/contacts/anna/people/x.vcf', {
      body: fill(2 * MAX_ITEM_BYTES),
      headers: VCF,
    });
    assertEquals(resultOf(contact), [403, 'max-resource-size']);
  });
});

Deno.test('a read-only calendar refuses with need-privileges', async () => {
  await withServer(async (world) => {
    const { send } = world;
    const club = '/dav/calendars/anna/club/';
    await world.send('PUT', '/dav/calendars/ben/club/a.ics', {
      user: 'ben',
      body: event('a'),
      headers: ICS,
    });
    assertEquals((await send('GET', `${club}a.ics`)).status, 200);
    const refused: [number, string] = [403, 'need-privileges'];
    assertEquals(
      resultOf(
        await send('PUT', `${club}a.ics`, { body: event('a'), headers: ICS }),
      ),
      refused,
    );
    const removal = await send('DELETE', `${club}a.ics`);
    assertEquals(resultOf(removal), refused);
    assertEquals(removal.text.includes('<d:unbind/>'), true);
    assertEquals(resultOf(await send('DELETE', club)), refused);
  });
});

Deno.test('places that take no items', async () => {
  await withServer(async ({ send }) => {
    const status = async (method: string, path: string) =>
      (await send(method, path, {
        ...(method === 'PUT' ? { body: event('a'), headers: ICS } : {}),
      })).status;
    assertEquals(await status('PUT', '/dav/calendars/anna/none/a.ics'), 409);
    assertEquals(await status('PUT', '/dav/contacts/anna/work/a.ics'), 409);
    assertEquals(await status('PUT', WORK), 405);
    assertEquals(await status('GET', WORK), 405);
    assertEquals(await status('GET', '/dav/calendars/anna/none/a.ics'), 404);
    assertEquals(await status('DELETE', '/dav/calendars/anna/'), 403);
    assertEquals(await status('DELETE', '/dav/calendars/anna/none/'), 404);
  });
});

Deno.test('a calendar is deleted, but not on a Facade', async () => {
  await withServer(async ({ send }) => {
    const refused = await send('DELETE', WORK, {
      headers: { 'if-match': '"a"' },
    });
    assertEquals(refused.status, 412);
    assertEquals((await send('DELETE', WORK)).status, 204);
    assertEquals((await send('GET', WORK)).status, 404);
    assertEquals(
      (await send('PROPFIND', WORK, { headers: { depth: '0' } })).status,
      404,
    );
  });
  await withServer(async ({ send }) => {
    assertEquals(resultOf(await send('DELETE', WORK)), [403, 'needs-home']);
  }, { role: 'facade' });
});

Deno.test('a full disk', async () => {
  await withServer(async (world) => {
    await put(world, `${WORK}a.ics`, event('a'));
    world.vault.setFull(true);
    const answer = await world.send('PUT', `${WORK}b.ics`, {
      body: event('b'),
      headers: ICS,
    });
    assertEquals(answer.status, 507);
    assertEquals((await world.send('DELETE', `${WORK}a.ics`)).status, 204);
  });
});

Deno.test('the If header with a sync token and an ETag', async () => {
  await withServer(async (world) => {
    const { send } = world;
    const path = `${WORK}a.ics`;
    const etag = await put(world, path, event('a'));
    const token = async () => {
      const { text } = await send('PROPFIND', WORK, {
        headers: { depth: '0' },
        body: '<propfind xmlns="DAV:"><prop><sync-token/></prop></propfind>',
      });
      return /urn:altay:sync:[^<]+/.exec(text)![0];
    };
    const status = async (condition: string) =>
      (await send('PUT', path, {
        body: event('a'),
        headers: { ...ICS, if: condition },
      })).status;
    const old = await token();
    assertEquals(await status(`<${WORK}> (<${old}>)`), 204);
    assertEquals(await status(`<${WORK}> (<${old}>)`), 412);
    assertEquals(await status(`([${etag}])`), 412);
    assertEquals(await status(`([${etag}]) (Not <DAV:no-lock>)`), 204);
    assertEquals(await status(`<${WORK}> (<${await token()}>)`), 204);
    assertEquals(await status('nonsense'), 400);
  });
});

Deno.test('MOVE to another calendar and within one', async () => {
  await withServer(async (world) => {
    const { send, vault } = world;
    vault.addCollection('anna', 'calendar', 'school');
    const school = '/dav/calendars/anna/school/';
    const etag = await put(world, `${WORK}a.ics`, event('a'));
    const move = async (
      from: string,
      destination: string,
      headers: Record<string, string> = {},
    ) =>
      resultOf(
        await send('MOVE', from, { headers: { destination, ...headers } }),
      );
    assertEquals(
      await move(`${WORK}a.ics`, `https://127.0.0.1:443${school}a.ics`, {
        'if-match': etag,
      }),
      [201, null],
    );
    assertEquals((await send('GET', `${WORK}a.ics`)).status, 404);
    assertEquals((await send('GET', `${school}a.ics`)).text, event('a'));
    assertEquals(await move(`${school}a.ics`, `${school}b.ics`), [201, null]);
    await put(world, `${WORK}b.ics`, event('b'));
    const from = `${WORK}b.ics`;
    assertEquals(await move(from, `${school}b.ics`, { overwrite: 'F' }), [
      412,
      null,
    ]);
    // Another UID stays, although overwriting is allowed (RFC 4791, 5.3.2.1).
    assertEquals(await move(from, `${school}b.ics`), [409, 'no-uid-conflict']);
    assertEquals((await send('GET', from)).text, event('b'));
    assertEquals((await send('GET', `${school}b.ics`)).text, event('a'));
    await put(world, `${WORK}same.ics`, event('a'));
    assertEquals(await move(`${WORK}same.ics`, `${school}b.ics`), [204, null]);
    await put(world, `${WORK}same.ics`, event('a'));
    assertEquals(await move(`${WORK}same.ics`, `${school}c.ics`), [
      409,
      'no-uid-conflict',
    ]);
    assertEquals(await move(from, from), [403, null]);
    assertEquals(await move(from, 'https://other.example/dav/x'), [502, null]);
    assertEquals(await move(from, '/dav/calendars/anna/none/b.ics'), [
      409,
      null,
    ]);
    assertEquals(await move(from, '/dav/calendars/anna/club/b.ics'), [
      403,
      'need-privileges',
    ]);
    assertEquals(await move(from, '/dav/calendars/anna/tasks/b.ics'), [
      403,
      'supported-calendar-component',
    ]);
    assertEquals(await move(from, '/dav/contacts/anna/people/b.ics'), [
      403,
      'supported-address-data',
    ]);
    assertEquals(await move(from, school), [403, null]);
    assertEquals(await move(`${WORK}none.ics`, `${school}x.ics`), [404, null]);
    assertEquals(await move(WORK, school), [403, null]);
    assertEquals((await send('MOVE', from)).status, 400);
    assertEquals((await send('GET', from)).status, 200);
  });
});

Deno.test('tasks go where tasks are kept', async () => {
  await withServer(async (world) => {
    await put(world, '/dav/calendars/anna/tasks/t.ics', task('t'));
    const answer = await world.send('GET', '/dav/calendars/anna/tasks/t.ics');
    assertEquals(answer.text, task('t'));
  });
});

Deno.test('a false If header stops every method', async () => {
  await withServer(async (world) => {
    const { send } = world;
    await put(world, `${WORK}a.ics`, event('a'));
    const status = async (
      method: string,
      path: string,
      headers: Record<string, string> = { if: '(<DAV:no-lock>)' },
      body?: string,
    ) => (await send(method, path, { headers, body })).status;
    const name = xml(
      'D:propertyupdate',
      '<D:set><D:prop><D:displayname>X</D:displayname></D:prop></D:set>',
    );
    assertEquals(await status('GET', `${WORK}a.ics`), 412);
    assertEquals(await status('MKCALENDAR', '/dav/calendars/anna/new/'), 412);
    assertEquals(await status('PROPPATCH', WORK, undefined, name), 412);
    assertEquals(await status('DELETE', WORK), 412);
    const any = { 'if-match': '*' };
    const none = { 'if-none-match': '*' };
    assertEquals(
      await status('MKCALENDAR', '/dav/calendars/anna/new/', any),
      412,
    );
    assertEquals(await status('PROPPATCH', WORK, none, name), 412);
    assertEquals(await status('PROPPATCH', WORK, any, name), 207);
    assertEquals(
      await status('MKCALENDAR', '/dav/calendars/anna/new/', none),
      201,
    );
    assertEquals(
      await status('GET', `${WORK}a.ics`, { if: '(Not <DAV:no-lock>)' }),
      200,
    );
  });
});

Deno.test('a body that breaks off does not hide what was done', async () => {
  const vault = family();
  const handler = await createDav({
    vault,
    content: new SmallContent(),
    mayCreate: true,
  });
  const call = (method: string, body: BodyInit | null) =>
    handler(
      new Request(`http://cal.example${WORK}a.ics`, {
        method,
        body,
        headers: { ...ICS, authorization: basic('anna', PASSWORD) },
      }),
    );
  assertEquals((await call('PUT', event('a'))).status, 201);
  const broken = new ReadableStream({
    start: (controller) => controller.error(new Error('gone')),
  });
  assertEquals((await call('DELETE', broken)).status, 204);
});
