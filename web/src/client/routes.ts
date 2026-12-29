// The address of every page.

const patterns = {
  home: '/',
  devices: '/devices',
  addDevice: '/devices/add',
  addDeviceFor: '/devices/add/:id',
  device: '/devices/:id',
  removeDevice: '/devices/:id/remove',
  calendars: '/calendars',
  createCalendar: '/calendars/new',
  createBook: '/calendars/new-book',
  calendar: '/calendars/:id',
  removeCalendar: '/calendars/:id/remove',
  people: '/people',
  addPerson: '/people/add',
  person: '/people/:id',
  removePerson: '/people/:id/remove',
  viewPerson: '/people/:id/view',
  conflicts: '/conflicts',
  conflict: '/conflicts/:id',
  refused: '/refused/:id',
  history: '/history/:id',
  unreadable: '/unreadable/:id',
  server: '/server',
  pair: '/server/pair',
  serverAddress: '/server/address',
  unpair: '/server/remove',
  unpairExposed: '/server/remove/exposed',
  recovery: '/recovery',
  repair: '/recovery/pair',
  settings: '/settings',
  name: '/settings/name',
  password: '/settings/password',
  browsers: '/settings/browsers',
  conflictSettings: '/settings/conflicts',
  backup: '/settings/backup',
  about: '/settings/about',
  myDevices: '/my/devices',
  myDevice: '/my/devices/:id',
  myCalendars: '/my/calendars',
  myPassword: '/my/password',
  setupPerson: '/setup/person',
  setupCalendar: '/setup/calendar',
} as const;

export type PageName = keyof typeof patterns;
export type Route = { page: PageName; id: string };

const compiled = (Object.entries(patterns) as [PageName, string][]).map(
  ([page, pattern]) => ({
    page,
    match: new RegExp(`^${pattern.replace(':id', '([^/]+)')}$`),
  }),
);

/** `null` when there is no such page. */
export function parseRoute(hash: string): Route | null {
  const path = hash.replace(/^#/, '') || '/';
  for (const { page, match } of compiled) {
    const found = match.exec(path);
    if (!found) continue;
    try {
      return { page, id: decodeURIComponent(found[1] ?? '') };
    } catch {
      return null;
    }
  }
  return null;
}

export function address(page: PageName, id = ''): string {
  return `#${patterns[page].replace(':id', () => encodeURIComponent(id))}`;
}

const ofMembers: PageName[] = [
  'myDevices',
  'myDevice',
  'myCalendars',
  'myPassword',
];

/** The page to show: a member only has their own, and nobody needs the setup any more. */
export function allowedRoute(
  route: Route | null,
  role: 'admin' | 'member',
): Route | null {
  const start: Route = {
    page: role === 'admin' ? 'home' : 'myDevices',
    id: '',
  };
  if (!route) return null;
  if (route.page.startsWith('setup')) return start;
  if (role === 'admin' || ofMembers.includes(route.page)) return route;
  return start;
}
