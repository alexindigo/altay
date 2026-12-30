// Who may see and change what: every route, asked by strangers, by members, and by other websites.
import { assert, assertEquals, assertMatch } from '@std/assert';
import { walkSync } from './walk.ts';
import type { RouteName } from '#altay/admin/handler.ts';
import { ROUTES } from '#altay/admin/routes.ts';
import { newId } from '#altay/crypto/ids.ts';
import { dump } from '../store/setup.ts';
import { type Browser, type Household, household, PASSWORD } from './web.ts';

const names = Object.keys(ROUTES) as RouteName[];
/** The ones that `types.ts` gives to everyone, and to everyone who is signed in. All others are for the admin. */
const ANYONE: RouteName[] = [
  'GET /session',
  'POST /session',
  'POST /setup/code',
  'POST /setup',
];
const PERSON: RouteName[] = [
  'DELETE /session',
  'GET /my/devices',
  'GET /my/devices/:device',
  'POST /my/devices/:device/setup',
  'POST /my/devices/:device/profile',
  'DELETE /my/devices/:device/profile',
  'GET /my/collections',
  'PUT /my/password',
  'GET /my/sessions',
  'DELETE /my/sessions/:browser',
];
const ADMIN = names.filter((name) =>
  !ANYONE.includes(name) && !PERSON.includes(name)
);

/** What belongs to Mara, with a request that would work if she asked. */
type Target = { path: string[]; body?: unknown };

async function targets(
  { web, mara, jun, family }: Household,
): Promise<
  { of: Record<string, Target>; secrets: string[]; profile: string }
> {
  const { browser } = mara;
  const setup = await browser.call('POST /devices', {
    body: { person: mara.id, kind: 'iphone', name: "Mara's secret phone" },
  });
  const device = setup.device.id;
  const profile = setup.profile!.path;
  const [session] = await browser.call('GET /my/sessions');
  const { id: calendar } = await browser.call('POST /collections', {
    body: {
      name: 'Surprise party',
      color: '#108176',
      owner: mara.id,
      contents: 'events',
    },
  });
  const one = (path: string[], body?: unknown): Target => ({ path, body });
  const of: Record<string, Target> = {
    '/my/devices/:device': one([device]),
    '/my/sessions/:browser': one([session.id]),
    'POST /people': one([], { name: 'E', username: 'eve', password: 'x' }),
    'PATCH /people/:person': one([jun.id], { password: 'mine now' }),
    'DELETE /people/:person': one([jun.id], { handOver: [] }),
    '/people/:person': one([mara.id]),
    'POST /devices': one([], { person: mara.id, kind: 'davx5' }),
    'PATCH /devices/:device': one([device], { name: 'Mine' }),
    '/devices/:device': one([device]),
    '/devices/:device/setup': one([device]),
    'POST /devices/:device/profile': one([device], {
      password: setup.password,
    }),
    'DELETE /devices/:device/profile': one([device]),
    '/my/devices/:device/setup': one([device]),
    'POST /my/devices/:device/profile': one([device], {
      password: setup.password,
    }),
    'DELETE /my/devices/:device/profile': one([device]),
    'POST /collections': one([], {
      name: 'x',
      color: '#108176',
      owner: jun.id,
      contents: 'events',
    }),
    'PATCH /collections/:id': one([family], { name: 'Mine' }),
    'PUT /collections/:id/shares/:person': one([family, jun.id], {
      access: 'write',
    }),
    '/collections/:id': one([calendar]),
    '/collections/:id/key': one([family]),
    '/collections/:id/shares/:person': one([family, jun.id]),
    '/items/:item': one([`${family}-${newId()}`]),
    'POST /items/:item/restore': one([`${family}-${newId()}`], {
      version: 'x',
      seen: [],
    }),
    '/items/:item/refused/:version': one([
      `${family}-${newId()}`,
      `${newId()}.1`,
    ]),
    '/unreadable/:edit': one([`${newId()}.1`]),
    '/unreadable/:edit/checked': one([`${newId()}.1`]),
    'POST /server': one([], { code: 'x', address: '203.0.113.7' }),
    'PUT /server/address': one([], { address: '203.0.113.7' }),
    'DELETE /server': one([], { exposed: false }),
    'PUT /settings': one([], { conflictDays: 1 }),
    'POST /recovery/accept-loss': one([], { collections: [] }),
  };
  const secrets = [
    mara.id,
    'mara',
    'Mara',
    family,
    'Family',
    calendar,
    'Surprise',
    device,
    profile,
    // The code alone would be enough.
    profile.slice(3),
    session.id,
    setup.password,
    web.node.dir,
  ];
  return { of, secrets, profile };
}

const targetOf = (of: Record<string, Target>, name: RouteName): Target =>
  of[name] ?? of[name.split(' ')[1]] ?? { path: [] };

function requireSilence(text: string, secrets: string[], name: string): void {
  for (const secret of secrets) {
    assert(!text.includes(secret), `${name} tells ${secret}`);
  }
}

Deno.test('the table of who may ask is the one of the types', () => {
  for (const name of names) {
    const expected = ANYONE.includes(name)
      ? 'anyone'
      : PERSON.includes(name)
      ? 'person'
      : 'admin';
    assertEquals(ROUTES[name].who, expected, name);
  }
  assertEquals(names.length, 53);
});

Deno.test('every route has its file, and there are no others', () => {
  const root = new URL('../../layers/api/', import.meta.url);
  const files = walkSync(root).filter((path) => !/\/\d+\.ts$/.test(path))
    .map((path) => {
      const [, pattern, method] = /^api\/v1(\/.*)\/([a-z]+)\.ts$/.exec(path)!;
      return `${method.toUpperCase()} ${pattern.replaceAll('#', ':')}`;
    });
  assertEquals(files.sort(), names.sort());
});

/** Asks everything, and checks that nothing changed and nothing was told. */
async function askAll(
  all: Household,
  browser: Browser,
  routes: RouteName[],
  code: string,
): Promise<void> {
  const { of, secrets, profile } = await targets(all);
  const before = await dump(all.web.node);
  for (const name of routes) {
    const { status, text, headers } = await browser.raw(
      name,
      targetOf(of, name),
    );
    assertEquals(JSON.parse(text).error, code, `${name}: ${status} ${text}`);
    assertEquals(headers.get('cache-control'), 'no-store');
    assertEquals(headers.get('set-cookie'), null);
    requireSilence(text, secrets, name);
  }
  assertEquals(await dump(all.web.node), before);
  // The refused requests have neither ended the address of the profile nor made another one.
  assertEquals((await all.web.phone(profile)).status, 200);
}

Deno.test('a stranger gets nothing', async () => {
  const all = await household();
  await using web = all.web;
  await askAll(all, web.browser(), [...PERSON, ...ADMIN], 'signed_out');
});

Deno.test('a cookie that is not from here is no better than none', async () => {
  const all = await household();
  await using web = all.web;
  const browser = web.browser();
  const own = all.mara.browser.cookie!;
  for (
    const cookie of [
      'altay=',
      `altay=${'a'.repeat(52)}`,
      `${own}a`,
      own.toUpperCase(),
      own.replace('altay', 'other'),
      // The one for HTTPS does not count here.
      own.replace('altay', '__Secure-altay'),
    ]
  ) {
    browser.cookie = cookie;
    await browser.refused('GET /overview', 'signed_out');
    browser.cookie = cookie;
    assertEquals(await browser.call('GET /session'), { state: 'signed-out' });
  }
});

Deno.test('a member gets nothing that is for the admin', async () => {
  const all = await household();
  await using _ = all.web;
  await askAll(all, all.jun.browser, ADMIN, 'admin_only');
});

Deno.test('what belongs to others does not exist for a member', async () => {
  const all = await household();
  await using web = all.web;
  const { of, secrets } = await targets(all);
  const { browser } = all.jun;
  const { path: [device] } = of['/my/devices/:device'];
  const { path: [session] } = of['/my/sessions/:browser'];
  for (
    const [theirs, name] of [
      [device, 'GET /my/devices/:device'],
      [device, 'POST /my/devices/:device/setup'],
      [device, 'DELETE /my/devices/:device/profile'],
      [session, 'DELETE /my/sessions/:browser'],
    ] as const
  ) {
    const real = await browser.refused(name, 'not_found', { path: [theirs] });
    const none = await browser.refused(name, 'not_found', { path: [newId()] });
    assertEquals(real, none);
  }
  await all.mara.browser.call('GET /overview');
  await all.mara.browser.call('PUT /collections/:id/shares/:person', {
    path: [all.family, all.jun.id],
    body: { access: 'read' },
  });
  await all.mara.browser.call('POST /devices', {
    body: { person: all.jun.id, kind: 'davx5' },
  });
  const [own] = await browser.call('GET /my/devices');
  const answers = [
    await browser.call('GET /session'),
    await browser.call('GET /my/devices'),
    await browser.call('GET /my/devices/:device', { path: [own.id] }),
    await browser.call('GET /my/collections'),
    await browser.call('GET /my/sessions'),
  ];
  // The shared calendar itself is now Jun's to see. Whose it is, is not.
  const others = secrets.filter((one) => ![all.family, 'Family'].includes(one));
  requireSilence(JSON.stringify(answers), others, 'my');
  const rows = await browser.call('GET /my/collections');
  assertEquals(rows.map(({ name, access, owned }) => [name, access, owned]), [
    ["Jun's calendar", 'write', true],
    ["Jun's contacts", 'write', true],
    ['Family', 'read', false],
  ]);
  assertEquals(web.node.role, 'home');
});

Deno.test('changes from another website are refused, also for the admin', async () => {
  const all = await household();
  await using web = all.web;
  const { of } = await targets(all);
  const before = await dump(web.node);
  const { port } = new URL(web.origin);
  const origins = [
    null,
    'null',
    'https://evil.example',
    `https://127.0.0.1:${port}`,
    'http://127.0.0.1',
    `${web.origin}.evil.example`,
  ];
  for (const name of names) {
    const [method, pattern] = name.split(' ');
    if (method === 'GET') continue;
    const { path, body } = targetOf(of, name);
    const parts = [...path];
    const filled = pattern.replace(/:[a-z]+/g, () => parts.shift()!);
    for (const origin of origins) {
      const { text } = await all.mara.browser.send(method, filled, {
        body: JSON.stringify(body ?? null),
        headers: origin === null ? {} : { origin },
      });
      assertEquals(JSON.parse(text).error, 'bad_origin', `${name} ${origin}`);
    }
  }
  assertEquals(await dump(web.node), before);
});

Deno.test('a removed person is out at once, and one with a new password too', async () => {
  const all = await household();
  await using web = all.web;
  const { mara, jun } = all;
  await mara.browser.call('PATCH /people/:person', {
    path: [jun.id],
    body: { password: 'another one' },
  });
  await jun.browser.refused('GET /my/devices', 'signed_out');
  await jun.browser.refused('POST /session', 'bad_login', {
    body: { username: 'jun', password: PASSWORD },
  });
  await jun.browser.signIn('jun', 'another one');
  await mara.browser.call('DELETE /people/:person', {
    path: [jun.id],
    body: { handOver: [] },
  });
  await jun.browser.refused('GET /my/devices', 'signed_out');
  await web.browser().refused('POST /session', 'bad_login', {
    body: { username: 'jun', password: 'another one' },
  });
});

Deno.test('the pages of the router and unknown paths tell nothing', async () => {
  const all = await household();
  await using _ = all.web;
  for (
    const path of ['/nothing', '/people/x/y', '/..%2f..%2f_status', '/%ff']
  ) {
    const { status, text } = await all.mara.browser.send('GET', path);
    assertEquals([status, JSON.parse(text).error], [404, 'not_found'], path);
  }
  const { status } = await all.mara.browser.send('POST', '/overview', {
    headers: { origin: all.web.origin },
  });
  assertEquals(status, 404);
  const outside = await fetch(`${all.web.origin}/_status`);
  assertMatch(await outside.text(), /not_found/);
});
