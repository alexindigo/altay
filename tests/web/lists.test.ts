import { assertEquals } from '@std/assert';
import type { AccessRow, Person } from '../../src/admin/types.ts';
import { deviceAccess } from '../../web/src/client/access.ts';
import { passwordLines } from '../../web/src/client/format.ts';
import { exampleMember, handOverOf } from '../../web/src/client/people.ts';
import { parseRoute } from '../../web/src/client/routes.ts';
import { currentTabs, navigationIcon } from '../../web/src/client/tabs.ts';
import { screens } from '../../web/dev/screens.ts';
import { scenarios } from '../../web/dev/household.ts';

const person = (id: string, role: Person['role'], devices: number): Person => ({
  id,
  name: id,
  username: id,
  role,
  devices,
});

Deno.test('the example is a member, best with a device', () => {
  const admin = person('a', 'admin', 3);
  const bare = person('b', 'member', 0);
  const busy = person('c', 'member', 1);
  assertEquals(exampleMember([admin, bare, busy])?.id, 'c');
  assertEquals(exampleMember([admin, bare])?.id, 'b');
  assertEquals(exampleMember([admin]), null);
});

Deno.test('only what was given to someone is handed over', () => {
  assertEquals(handOverOf(['', 'c1 p2', '']), [{
    collection: 'c1',
    owner: 'p2',
  }]);
});

Deno.test('the access of a device in one line', () => {
  const row = (name: string, access: AccessRow['access']): AccessRow => ({
    id: name,
    name,
    color: null,
    contents: ['events'],
    access,
    owned: false,
  });
  assertEquals(deviceAccess([]), {
    note: 'No calendars or address books',
    value: '',
  });
  assertEquals(deviceAccess([row('A', 'write'), row('B', 'write')]), {
    note: 'A and B',
    value: 'Can change',
  });
  assertEquals(deviceAccess([row('A', 'read'), row('B', 'write')]), {
    note: 'B: can change / A: can view',
    value: '',
  });
});

Deno.test('a password is two lines of four groups', () => {
  assertEquals(passwordLines('able-bacon-cab-dab'), ['able-bacon-', 'cab-dab']);
});

Deno.test('the tab of a page is marked, also for what lies below it', () => {
  const marked = (hash: string) =>
    currentTabs('admin', parseRoute(hash)).filter(({ current }) => current)
      .map(({ text }) => text);
  assertEquals(marked('#/'), ['Overview']);
  assertEquals(marked('#/devices/add'), ['Devices']);
  assertEquals(marked('#/history/x'), ['Conflicts']);
  assertEquals(marked('#/settings'), []);
  assertEquals(marked('#/nothing'), []);
  assertEquals(
    currentTabs('member', parseRoute('#/my/devices/x')).map(({ current }) =>
      current
    ),
    [true, false],
  );
});

Deno.test('the build is asked for exactly the icons that have a name', async () => {
  const source = await Deno.readTextFile(
    new URL('../../web/src/components/Icon.tsx', import.meta.url),
  );
  const table = source.slice(
    source.indexOf('const names'),
    source.indexOf('as const'),
  );
  const named = [...table.matchAll(/: '([a-z-]+)'/g)].map(([, name]) => name);
  const asked = /outline\/\{([^}]+)\}/.exec(source)?.[1].split(',') ?? [];
  assertEquals([...asked].sort(), [...named].sort());
});

Deno.test('every screen has its scenario, and its own name', () => {
  assertEquals(screens.filter(({ scenario }) => !scenarios[scenario]), []);
  assertEquals(new Set(screens.map(({ name }) => name)).size, screens.length);
});

Deno.test('Ridgeline navigation preserves the original non-navigation icons', () => {
  assertEquals(
    currentTabs('admin', parseRoute('#/')).map(({ icon }) =>
      navigationIcon(icon)
    ),
    [
      'ridge-overview',
      'ridge-devices',
      'ridge-cal',
      'ridge-people',
      'ridge-fork',
    ],
  );
  assertEquals(navigationIcon('back'), 'back');
  assertEquals(navigationIcon('more'), 'more');
  assertEquals(navigationIcon('ok'), 'ok');
});

Deno.test('the finite local glyph catalog keeps every approved outline', async () => {
  const source = await Deno.readTextFile(
    new URL('../../web/src/components/Icon.tsx', import.meta.url),
  );
  const local = source.slice(
    source.indexOf('const marks'),
    source.indexOf('declare global'),
  );
  assertEquals(
    [...local.matchAll(/'ridge-([a-z]+)'/g)].map(([, name]) => name),
    [
      'overview',
      'devices',
      'cal',
      'people',
      'fork',
      'down',
      'warn',
      'refresh',
      'arrow',
      'ok',
      'xmark',
      'right',
      'phone',
      'laptop',
    ],
  );
  assertEquals(/<use|<script|<image|href=/.test(local), false);
});
