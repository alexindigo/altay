import { assertEquals, assertStringIncludes } from '@std/assert';
import { NotNowError } from '#altay/contract/vault.ts';
import { createDav, isDavRequest } from '#altay/dav/app.ts';
import { BusyError } from '#altay/login/turns.ts';
import { FakeVault } from '#altay/testing/fake-vault.ts';
import { SmallContent } from './small-content.ts';
import {
  namesIn,
  partsOf,
  propfindBody,
  valueOf,
  withServer,
} from './harness.ts';
import { basic, PASSWORD } from './samples.ts';

const CHALLENGE = 'Basic realm="Altay", charset="UTF-8"';
const COMPLIANCE =
  '1, 3, access-control, extended-mkcol, calendar-access, addressbook';
const PLACES = [
  '/',
  '/.well-known/caldav',
  '/.well-known/caldav/',
  '/.well-known/carddav',
  '/.well-known/carddav/',
];

Deno.test('the first address answers in place, without a redirect', async () => {
  await withServer(async ({ send }) => {
    const body = propfindBody('D:current-user-principal', 'D:principal-URL');
    for (const path of PLACES) {
      const first = await send('PROPFIND', path, {
        user: null,
        headers: { depth: '0' },
        body,
      });
      assertEquals(first.status, 401, path);
      assertEquals(first.headers.get('www-authenticate'), CHALLENGE);
      const second = await send('PROPFIND', path, {
        headers: { depth: '0' },
        body,
      });
      assertEquals(second.status, 207, path);
      const [part, ...others] = partsOf(second);
      assertEquals(others, []);
      assertEquals(part.href, path);
      for (const name of ['current-user-principal', 'principal-URL']) {
        assertEquals(valueOf(part, name), '/dav/principals/anna/');
      }
      const options = await send('OPTIONS', path);
      assertEquals(options.status, 200);
      assertEquals(options.headers.get('dav'), COMPLIANCE);
      assertEquals((await send('OPTIONS', path, { user: null })).status, 401);
    }
  });
});

Deno.test('other methods on the well-known addresses are redirected by path', async () => {
  await withServer(async ({ send }) => {
    for (const path of PLACES.slice(1)) {
      for (const method of ['GET', 'HEAD', 'REPORT', 'POST', 'PUT']) {
        const answer = await send(method, path, { user: null });
        assertEquals(answer.status, 301, `${method} ${path}`);
        assertEquals(answer.headers.get('location'), '/dav/');
        assertEquals(answer.headers.get('cache-control'), 'no-cache');
      }
    }
  });
});

Deno.test('every method and path below /dav/ asks for the login', async () => {
  await withServer(async ({ send }) => {
    const paths = [
      '/dav',
      '/dav/',
      '/dav/unknown',
      '/dav/principals/anna/',
      '/dav/calendars/ben/club/',
      '/dav/calendars/anna/work/a.ics',
    ];
    const methods = [
      'OPTIONS',
      'PROPFIND',
      'GET',
      'HEAD',
      'PUT',
      'REPORT',
      'MKCALENDAR',
      'POST',
      'LOCK',
    ];
    for (const path of paths) {
      for (const method of methods) {
        const answer = await send(method, path, { user: null });
        assertEquals(answer.status, 401, `${method} ${path}`);
        assertEquals(answer.headers.get('www-authenticate'), CHALLENGE);
        assertEquals(answer.headers.get('dav'), COMPLIANCE);
      }
    }
  });
});

Deno.test('a wrong login gets the same challenge, and no login is not a try', async () => {
  await withServer(async ({ send, vault }) => {
    await send('OPTIONS', '/dav/', { user: null });
    await send('OPTIONS', '/dav/', {
      user: null,
      headers: { authorization: 'Bearer abc' },
    });
    assertEquals(vault.unlocks, 0);
    for (const [user, password] of [['anna', 'no'], ['nobody', PASSWORD]]) {
      const answer = await send('PROPFIND', '/dav/', { user, password });
      assertEquals(answer.status, 401);
      assertEquals(answer.headers.get('www-authenticate'), CHALLENGE);
      assertEquals(answer.text, '');
    }
    assertEquals(vault.unlocks, 2);
  });
});

Deno.test('a mail address as username, also as iOS sends it', async () => {
  await withServer(async ({ send, vault }) => {
    vault.addUser('eva@example.org', PASSWORD);
    for (const user of ['eva@example.org', 'eva%40example.org']) {
      const answer = await send('PROPFIND', '/dav/', {
        user,
        headers: { depth: '0' },
        body: propfindBody('D:current-user-principal'),
      });
      const [part] = partsOf(answer);
      const principal = valueOf(part, 'current-user-principal')!;
      assertEquals(principal, '/dav/principals/eva%40example.org/');
      const own = await send('PROPFIND', principal, {
        user,
        headers: { depth: '0' },
        body: propfindBody(
          'C:calendar-user-address-set',
          'S:email-address-set',
        ),
      });
      assertStringIncludes(own.text, 'mailto:eva@example.org');
      assertEquals(partsOf(own)[0].found.has('email-address-set'), true);
    }
  });
});

/** Reads one answer without a body or with `Content-Length`. */
async function readAnswer(connection: Deno.Conn): Promise<string> {
  const decoder = new TextDecoder();
  const buffer = new Uint8Array(65536);
  let text = '';
  while (true) {
    const size = await connection.read(buffer);
    if (size === null) return text;
    text += decoder.decode(buffer.subarray(0, size), { stream: true });
    const end = text.indexOf('\r\n\r\n');
    if (end < 0) continue;
    const length = /content-length: *(\d+)/i.exec(text.slice(0, end))?.[1];
    if (text.length >= end + 4 + Number(length ?? 0)) return text;
  }
}

Deno.test('the connection survives a challenge, also with a body on the way', async () => {
  await withServer(async ({ port }) => {
    const connection = await Deno.connect({ hostname: '127.0.0.1', port });
    try {
      const encoder = new TextEncoder();
      const write = async (bytes: Uint8Array) => {
        for (let at = 0; at < bytes.length;) {
          at += await connection.write(bytes.subarray(at));
        }
      };
      const body = propfindBody('D:current-user-principal');
      const head = (method: string, length: number, more = '') =>
        `${method} /dav/ HTTP/1.1\r\nHost: cal.example\r\nDepth: 0\r\n` +
        `Content-Length: ${length}\r\n${more}\r\n`;
      await write(encoder.encode(head('PROPFIND', body.length) + body));
      assertStringIncludes(await readAnswer(connection), 'HTTP/1.1 401 ');
      const large = 'x'.repeat(1_000_000);
      await write(encoder.encode(head('PUT', large.length) + large));
      assertStringIncludes(await readAnswer(connection), 'HTTP/1.1 401 ');
      const login = `Authorization: ${basic('anna', PASSWORD)}\r\n`;
      await write(encoder.encode(head('PROPFIND', body.length, login) + body));
      const last = await readAnswer(connection);
      assertStringIncludes(last, 'HTTP/1.1 207 ');
      assertStringIncludes(last, '/dav/principals/anna/');
    } finally {
      connection.close();
    }
  });
});

Deno.test('from the principal to the homes', async () => {
  await withServer(async ({ send }) => {
    const answer = await send('PROPFIND', '/dav/principals/anna/', {
      headers: { depth: '0' },
      body: propfindBody(
        'C:calendar-home-set',
        'A:addressbook-home-set',
        'D:resourcetype',
        'D:displayname',
      ),
    });
    const [part] = partsOf(answer);
    assertEquals(valueOf(part, 'calendar-home-set'), '/dav/calendars/anna/');
    assertEquals(valueOf(part, 'addressbook-home-set'), '/dav/contacts/anna/');
    assertEquals(namesIn(part, 'resourcetype'), ['collection', 'principal']);
    assertEquals(valueOf(part, 'displayname'), 'anna');
    assertEquals(answer.headers.get('dav'), COMPLIANCE);
  });
});

Deno.test('OPTIONS names the methods, and other users are not found', async () => {
  await withServer(async ({ send }) => {
    const item = await send('OPTIONS', '/dav/calendars/anna/work/x.ics');
    assertEquals(item.status, 200);
    assertStringIncludes(item.headers.get('allow')!, 'MOVE');
    for (
      const path of [
        '/dav/principals/ben/',
        '/dav/principals/nobody/',
        '/dav/calendars/ben/',
        '/dav/calendars/ben/club/',
        '/dav/calendars/ben/club/a.ics',
        '/dav/other/',
      ]
    ) {
      for (const method of ['OPTIONS', 'PROPFIND', 'DELETE']) {
        const answer = await send(method, path, { headers: { depth: '0' } });
        assertEquals(answer.status, 404, `${method} ${path}`);
      }
    }
  });
});

Deno.test('what belongs to this layer', async () => {
  assertEquals(isDavRequest('GET', '/'), false);
  assertEquals(isDavRequest('PROPFIND', '/'), true);
  assertEquals(isDavRequest('GET', '/.well-known/carddav'), true);
  assertEquals(isDavRequest('GET', '/.well-known/acme-challenge/x'), false);
  assertEquals(isDavRequest('GET', '/dav/nothing'), true);
  assertEquals(isDavRequest('GET', '/_status'), false);
  await withServer(async ({ send }) => {
    assertEquals((await send('GET', '/_status')).status, 404);
    assertEquals((await send('GET', '/')).status, 404);
    assertEquals((await send('PROPFIND', '/dav/%FF')).status, 400);
    const locked = await send('LOCK', '/dav/calendars/anna/work/a.ics');
    assertEquals(locked.status, 405);
    assertStringIncludes(locked.headers.get('allow')!, 'PUT');
  });
});

Deno.test('an error of the store says nothing to the app or the log', async () => {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...parts: unknown[]) => lines.push(parts.join(' '));
  try {
    await withServer(async ({ send, vault }) => {
      vault.setBroken(true);
      const answer = await send('PROPFIND', '/dav/calendars/anna/work/');
      assertEquals(answer.status, 500);
      assertEquals(answer.text, '');
    });
  } finally {
    console.error = original;
  }
  assertEquals(lines, ['dav: internal error (Error)']);
});

Deno.test('a store that fails after the login gives 500, never 404', async () => {
  const original = console.error;
  console.error = () => {};
  try {
    await withServer(async ({ send, vault }) => {
      const unlock = vault.unlock.bind(vault);
      vault.unlock = async (username, password) => {
        vault.setBroken(false);
        const session = await unlock(username, password);
        vault.setBroken(true);
        return session;
      };
      const work = '/dav/calendars/anna/work/';
      for (const method of ['PROPFIND', 'GET', 'PUT', 'DELETE']) {
        const path = method === 'PROPFIND' ? work : `${work}a.ics`;
        const { status, text } = await send(method, path, {
          headers: { depth: '0' },
        });
        assertEquals([method, status, text], [method, 500, '']);
      }
    });
  } finally {
    console.error = original;
  }
});

Deno.test('a phone that has to wait for its password to be checked gets 503 and not 401', async () => {
  await withServer(async ({ send, vault }) => {
    vault.unlock = () => Promise.reject(new BusyError());
    for (const path of ['/dav/', '/.well-known/caldav']) {
      const { status, headers } = await send('PROPFIND', path);
      assertEquals([path, status], [path, 503]);
      assertEquals(headers.get('retry-after'), '20');
      assertEquals(headers.get('www-authenticate'), null);
    }
  });
});

Deno.test('the vault is told where a request comes from', async () => {
  const vault = new FakeVault();
  const seen: unknown[] = [];
  vault.unlock = (...all) => {
    seen.push(all);
    return Promise.resolve(null);
  };
  const dav = await createDav({
    vault,
    content: new SmallContent(),
    mayCreate: true,
  });
  const ask = (path: string, info?: unknown) =>
    dav(
      new Request(`https://altay.test${path}`, {
        method: 'PROPFIND',
        headers: { authorization: `Basic ${btoa('anna:one two')}` },
      }),
      info,
    );
  await ask('/dav/', { remoteAddress: '192.0.2.7' });
  await ask('/.well-known/carddav', { remoteAddress: '2001:db8::1' });
  await ask('/dav/');
  assertEquals(seen, [
    ['anna', 'one two', '192.0.2.7'],
    ['anna', 'one two', '2001:db8::1'],
    ['anna', 'one two', undefined],
  ]);
});

Deno.test('what the store cannot answer now is asked again, not taken for empty', async () => {
  await withServer(async ({ send, vault }) => {
    const unlock = vault.unlock.bind(vault);
    const later = () => Promise.reject(new NotNowError());
    const ask = async (root: number) => {
      for (const path of ['/dav/', '/dav/calendars/anna/work/']) {
        const { status, headers } = await send('PROPFIND', path, {
          headers: { depth: '0' },
        });
        const expected = path === '/dav/' ? root : 503;
        assertEquals([path, status], [path, expected]);
        const wait = headers.get('retry-after');
        assertEquals(wait, status === 503 ? '60' : null);
      }
    };
    // Nothing can be told yet, not even whether the password is right.
    vault.unlock = later;
    await ask(503);
    // The access is taken away during the request.
    vault.unlock = async (username, password) => {
      const session = await unlock(username, password);
      return session && Object.assign(session, { collection: later });
    };
    await ask(207);
  });
});
