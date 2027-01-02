// The places at the top of the page, for each role.
import type { Role } from '../../../src/admin/types.ts';
import { address, type PageName, type Route } from './routes.ts';

type TabSpec = {
  page: PageName;
  text: string;
  icon: 'home' | 'devices' | 'calendars' | 'people' | 'conflicts';
  under: string[];
};

const tabs: Record<Role, TabSpec[]> = {
  admin: [
    { page: 'home', text: 'Overview', icon: 'home', under: ['/'] },
    { page: 'devices', text: 'Devices', icon: 'devices', under: ['/devices'] },
    {
      page: 'calendars',
      text: 'Calendars',
      icon: 'calendars',
      under: ['/calendars'],
    },
    { page: 'people', text: 'People', icon: 'people', under: ['/people'] },
    {
      page: 'conflicts',
      text: 'Conflicts',
      icon: 'conflicts',
      under: ['/conflicts', '/refused', '/history', '/unreadable'],
    },
  ],
  member: [
    {
      page: 'myDevices',
      text: 'Devices',
      icon: 'devices',
      under: ['/my/devices'],
    },
    {
      page: 'myCalendars',
      text: 'Calendars',
      icon: 'calendars',
      under: ['/my/calendars'],
    },
  ],
};

/** Navigation uses the new marks without changing icons in forms or detail pages. */
export function navigationIcon<T extends string>(icon: T) {
  const marks = {
    home: 'ridge-overview',
    devices: 'ridge-devices',
    calendars: 'ridge-cal',
    people: 'ridge-people',
    conflicts: 'ridge-fork',
  } as const;
  return marks[icon as keyof typeof marks] ?? icon;
}

export function currentTabs(role: Role, route: Route | null) {
  const here = route ? address(route.page, route.id).slice(1) : '';
  return tabs[role].map(({ page, text, icon, under }) => ({
    to: address(page),
    text,
    icon,
    current: under.some((path) =>
      here === path || (path !== '/' && here.startsWith(`${path}/`))
    ),
  }));
}
