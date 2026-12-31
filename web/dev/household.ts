// An invented family, for looking at the pages and for testing them. Nothing here is real.
import type {
  AccessDifference,
  Browser,
  Certificate,
  Collection,
  Contents,
  DeviceKind,
  Installation,
  ItemContent,
  ItemKind,
  ItemRef,
  Link,
  LinkProblem,
  LinkWaits,
  LostCollection,
  Minute,
  Removal,
  Role,
  Settings,
  UnreadableEdit,
  Version,
} from '../../src/admin/types.ts';
import { DEFAULT_CONFLICT_DAYS } from '../../src/admin/types.ts';
import type { Access } from '../../src/contract/revision.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** 10:42 on a Saturday morning, in New York. */
export const NOW = Date.UTC(2026, 11, 26, 15, 42);
const today = (hour: number, minute: number) =>
  Date.UTC(2026, 11, 26, hour + 5, minute);

export type Member = {
  id: string;
  name: string;
  username: string;
  role: Role;
  password: string | null;
};
export type StoredDevice = {
  id: string;
  name: string;
  kind: DeviceKind;
  person: string;
  lastSeen: number | null;
};
export type StoredCollection = {
  id: string;
  name: string;
  color: Collection['color'];
  contents: Contents[];
  owner: string;
  shares: Map<string, Access>;
};
export type StoredItem = {
  id: string;
  /** An event, unless it says something else. */
  kind?: ItemKind;
  collection: string;
  removed?: boolean;
  versions: Version[];
  otherDifferences: boolean;
};

export type Household = {
  publicName: string | null;
  setupDone: boolean;
  /** Who is signed in. */
  session: string | null;
  installation: Installation | null;
  failures: number;
  pausedUntil: number | null;
  people: Member[];
  devices: StoredDevice[];
  collections: StoredCollection[];
  items: StoredItem[];
  unreadable: UnreadableEdit[];
  /** Whether there is a device of that name again is seen when somebody asks. */
  removals: Omit<Removal, 'again'>[];
  link: Link;
  certificate: Certificate;
  /** The disk of Home. */
  isFull: boolean;
  /** The ID of a collection that has lost its name. */
  nameless: string | null;
  /** The public server speaks of a restore that nobody at Home knows of. */
  asked: boolean;
  /** Collections with a key that a removed server knew. */
  keysLeft: number;
  browsers: Browser[];
  /** How long the next address of a profile lasts, when that is not 15 minutes. */
  profileMs?: number;
  /** How long it still works once it was loaded, when that is not 5 minutes. */
  againMs?: number;
  /**
   * `none`: Home has no certificate that phones accept, so it cannot sign a profile. `unknown`: its authority is not a
   * public one. `ends`: right after the profile was made.
   */
  signature?: 'none' | 'unknown' | 'ends';
  settings: Settings;
  recovery:
    | { state: 'none' }
    | {
      state: 'paused' | 'review';
      backupAt: number | null;
      old: boolean;
      paired: boolean;
      waiting: boolean;
      lostDevices: number;
      unrecoverable: LostCollection[];
      differences: AccessDifference[];
    };
};

const person = (id: string, name: string, role: Role = 'member'): Member => ({
  id,
  name,
  username: id,
  role,
  password: id === 'nina' ? null : 'example',
});

export const people = [
  person('mara', 'Mara Vale', 'admin'),
  person('theo', 'Theo Alexandrov-Winterbourne'),
  person('jun', 'Jun Vale'),
  person('nina', 'Nina Alexandrov-Winterbourne'),
];

const collection = (
  id: string,
  name: string,
  color: string,
  contents: Contents[],
  owner: string,
  shares: Record<string, Access> = {},
): StoredCollection => ({
  id,
  name,
  color,
  contents,
  owner,
  shares: new Map(Object.entries(shares)),
});

const BLUE = '#226cd3';
const PINE = '#108176';
const BERRY = '#ac468b';
const GOLD = '#b96b16';

function collections(): StoredCollection[] {
  return [
    collection('weekends', 'Family weekends', BLUE, ['events'], 'mara', {
      theo: 'write',
      jun: 'read',
    }),
    collection('errands', 'Winter errands', BERRY, ['tasks'], 'mara'),
    collection('jun-events', "Jun's calendar", PINE, ['events'], 'jun'),
    collection('theo-events', "Theo's calendar", BLUE, ['events'], 'theo'),
    collection('nina-events', "Nina's calendar", BERRY, ['events'], 'nina'),
    collection('contacts', 'Family contacts', GOLD, ['contacts'], 'mara', {
      theo: 'write',
    }),
    collection('theo-contacts', "Theo's contacts", GOLD, ['contacts'], 'theo'),
    collection('jun-contacts', "Jun's contacts", GOLD, ['contacts'], 'jun'),
    collection('nina-contacts', "Nina's contacts", GOLD, ['contacts'], 'nina'),
  ];
}

function devices(): StoredDevice[] {
  return [
    {
      id: 'mara-phone',
      name: "Mara's iPhone",
      kind: 'iphone',
      person: 'mara',
      lastSeen: today(10, 41),
    },
    {
      id: 'theo-laptop',
      name: "Theo's kitchen laptop",
      kind: 'thunderbird',
      person: 'theo',
      lastSeen: today(10, 36),
    },
    {
      id: 'jun-phone',
      name: "Jun's Pixel 8",
      kind: 'davx5',
      person: 'jun',
      lastSeen: today(9, 58),
    },
  ];
}

const unconnected = (): StoredDevice[] =>
  (['jun', 'mara'] as const).map((person) => ({
    id: `${person}-new`,
    name: `${person === 'jun' ? 'Jun' : 'Mara'}'s new iPhone`,
    kind: 'iphone',
    person,
    lastSeen: null,
  }));

const inHalfAYear = (at: number) => at + DEFAULT_CONFLICT_DAYS * DAY;

const rehearsal = (from: string, to: string): ItemContent => ({
  title: 'Winter concert rehearsal',
  start: { date: '2026-12-27', time: from, zone: 'America/New_York' },
  end: { date: '2026-12-27', time: to, zone: 'America/New_York' },
  place: 'Cedar Hall',
  details: [{ name: 'notes', value: 'Bring the blue folder.' }],
});

const concert = (competes: boolean): StoredItem => ({
  id: 'concert',
  collection: 'weekends',
  otherDifferences: false,
  versions: [
    {
      id: 'concert-3',
      state: 'shown',
      recordedBy: 'home',
      recordedAt: today(10, 23),
      content: rehearsal('17:00', '18:00'),
    },
    {
      id: 'concert-2',
      recordedBy: 'away',
      recordedAt: today(10, 19),
      content: rehearsal('16:00', '17:00'),
      ...competes
        ? {
          state: 'competing',
          deletedAt: inHalfAYear(today(10, 31)),
          waitsFor: null,
        }
        : { state: 'replaced' },
    },
    {
      id: 'concert-1',
      state: 'replaced',
      recordedBy: 'home',
      recordedAt: Date.UTC(2026, 11, 24, 14, 3),
      content: rehearsal('15:30', '16:30'),
    },
  ],
});

/** An edit that was made on an old copy of the rehearsal. */
const late = (): Version => ({
  id: 'concert-late',
  state: 'refused',
  recordedBy: 'home',
  recordedAt: today(10, 40),
  content: rehearsal('16:30', '17:30'),
  deletedAt: inHalfAYear(today(10, 40)),
  person: ref('mara'),
  device: { id: 'mara-phone', name: "Mara's iPhone" },
});

function withLate(item: StoredItem): StoredItem {
  const at = item.versions.findIndex(({ state }) => state === 'replaced');
  return { ...item, versions: item.versions.toSpliced(at, 0, late()) };
}

/** Versions at one time that differ in something else. */
function alike(id: string, change: Partial<ItemContent>): StoredItem {
  const [shown, other] = concert(true).versions;
  const content = { ...rehearsal('17:00', '18:00'), ...change };
  return {
    ...concert(true),
    id,
    versions: [shown, { ...other, content } as Version, {
      ...late(),
      id: `${id}-late`,
      content,
    } as Version],
  };
}

const deletedConcert = (): StoredItem => {
  const [shown, , first] = concert(false).versions;
  return {
    ...concert(false),
    versions: [
      {
        id: 'concert-4',
        state: 'shown',
        recordedBy: 'home',
        recordedAt: today(10, 41),
        content: null,
      },
      late(),
      { ...shown, state: 'replaced', content: shown.content },
      first,
    ],
  };
};

/** Conflicts that cannot be deleted yet. In the second one 3:00 PM was filed under the name of another event. */
function undeletable(): StoredItem[] {
  const [shown, other, first] = concert(true).versions;
  const wait = (
    id: string,
    start: string,
    waitsFor: 'server' | 'other-version',
  ): Version => ({
    id,
    state: 'competing',
    recordedBy: 'home',
    recordedAt: today(9, 5),
    content: rehearsal(start, '18:00'),
    deletedAt: null,
    waitsFor,
  });
  return [
    {
      ...concert(true),
      versions: [shown, wait('concert-2', '16:00', 'server'), first],
    },
    {
      ...concert(true),
      id: 'filed-twice',
      versions: [shown, other, wait('concert-0', '15:00', 'other-version')],
    },
  ];
}

/** Long, odd and hostile text, as other people's apps may send it. */
export const HOSTILE = '<img src=x onerror="document.title=\'broken\'">';

const oddItems = (): StoredItem[] => [
  {
    id: 'odd',
    collection: 'weekends',
    otherDifferences: true,
    versions: [
      {
        id: 'odd-3',
        state: 'shown',
        recordedBy: 'away',
        recordedAt: today(10, 20),
        content: {
          title: `${HOSTILE} ${'Averyverylongword'.repeat(8)}`,
          start: { date: '2027-01-02', time: null, zone: null },
          end: { date: '2027-01-03', time: null, zone: null },
          place: null,
          details: [
            { name: 'notes', value: `${HOSTILE}\nSecond line` },
            { name: 'repeats', value: 'Every week on Saturday' },
          ],
        },
      },
      {
        id: 'odd-2',
        state: 'competing',
        deletedAt: inHalfAYear(NOW),
        waitsFor: null,
        recordedBy: 'home',
        recordedAt: today(10, 20),
        content: {
          title: null,
          start: { date: '2027-01-09', time: null, zone: null },
          end: { date: '2027-01-09', time: null, zone: null },
          place: 'x'.repeat(150),
          details: [],
        },
      },
      {
        id: 'odd-1',
        state: 'competing',
        deletedAt: inHalfAYear(NOW),
        waitsFor: null,
        recordedBy: 'away',
        recordedAt: today(9, 2),
        content: {
          title: 'Short',
          start: { date: '2027-01-09', time: '08:05', zone: 'UTC' },
          end: { date: '2027-01-09', time: '09:35', zone: 'UTC' },
          place: null,
          details: [{ name: 'guests', value: 'jun@example.com' }],
        },
      },
      {
        id: 'odd-0',
        state: 'replaced',
        recordedBy: 'home',
        recordedAt: Date.UTC(2025, 2, 1),
        content: null,
      },
    ],
  },
];

/** Each function gives one minute, counted back from the present one. */
export function minutes(kind: (ago: number) => Minute): Minute[] {
  return Array.from({ length: 30 }, (_, index) => kind(29 - index));
}

type Linked = Exclude<Link, { state: 'none' }>;

const healthy = (): Linked => ({
  state: 'up',
  address: '203.0.113.7',
  port: 8443,
  unanswered: false,
  since: NOW - 3 * DAY,
  checking: false,
  nextCheck: NOW + 3 * MINUTE,
  lastSync: NOW - 2 * MINUTE,
  inSync: true,
  problem: null,
  waits: null,
  clockDifference: 400,
  minutes: minutes(() => 'up'),
});

/** Calendars that DAVx5 made, and what was changed in them. */
const mixed = (): Partial<Household> => {
  const [shown, other] = concert(true).versions;
  const task = (title: string | null, day: number): ItemContent => ({
    title,
    start: null,
    end: { date: `2026-12-${day}`, time: null, zone: null },
    place: null,
    details: [],
  });
  return {
    collections: [
      ...collections(),
      collection('garden', 'Garden', PINE, ['events', 'tasks'], 'mara', {
        jun: 'read',
      }),
      collection(
        'journal',
        "Jun's journal",
        BERRY,
        ['events', 'tasks', 'notes'],
        'jun',
      ),
    ],
    items: [
      {
        id: 'seeds',
        kind: 'task',
        collection: 'garden',
        otherDifferences: false,
        versions: [
          { ...shown, content: task('Order seeds', 30) },
          { ...other, content: task('Order seeds', 28) } as Version,
        ],
      },
      {
        id: 'note',
        kind: 'note',
        collection: 'journal',
        otherDifferences: false,
        versions: [
          { ...shown, content: { ...task(null, 28), end: null } },
        ],
      },
    ],
  };
};

const oldTablet = (): Household['removals'][number] => ({
  device: 'theo-tablet',
  name: "Theo's old iPad",
  person: ref('theo'),
  removedAt: today(10, 32),
});

const ref = (id: string) => {
  const { name, username } = people.find((one) => one.id === id)!;
  return { id, name, username };
};

function everyday(): Household {
  return {
    publicName: 'sync.vale.example',
    setupDone: true,
    session: 'mara',
    installation: 'compose',
    failures: 0,
    pausedUntil: null,
    people: people.map((one) => ({ ...one })),
    devices: devices(),
    collections: collections(),
    items: [concert(false)],
    unreadable: [],
    removals: [],
    link: healthy(),
    certificate: {
      state: 'ready',
      validUntil: Date.UTC(2027, 2, 24, 12),
      source: 'server',
    },
    isFull: false,
    nameless: null,
    asked: false,
    keysLeft: 0,
    browsers: [
      { id: 'mac', name: 'Safari on Mac', lastUsed: NOW, current: true },
      {
        id: 'linux',
        name: 'Firefox on Linux',
        lastUsed: Date.UTC(2026, 11, 25, 1, 35),
        current: false,
      },
    ],
    recovery: { state: 'none' },
    settings: { conflictDays: DEFAULT_CONFLICT_DAYS },
  };
}

const unreadable = (): UnreadableEdit => ({
  id: 'edit-1',
  collection: {
    id: 'weekends',
    name: 'Family weekends',
    color: BLUE,
    contents: ['events'],
  },
  receivedAt: today(10, 33),
});

const expiredFiles: Certificate = {
  state: 'failed',
  source: 'files',
  reason: null,
  validUntil: null,
};

const localOnly = (): Partial<Household> => ({
  link: { state: 'none' },
  certificate: {
    state: 'ready',
    validUntil: Date.UTC(2027, 2, 24, 12),
    source: 'files',
  },
});

const down = (): Partial<Household> => ({
  link: {
    ...healthy(),
    state: 'down',
    unanswered: true,
    since: today(10, 27),
    lastSync: today(10, 26),
    minutes: minutes((ago) => ago <= 15 ? 'down' : 'up'),
  },
  removals: [oldTablet()],
});

const reconnecting = (): Partial<Household> => {
  const base = down();
  return {
    ...base,
    link: { ...base.link as Linked, checking: true, nextCheck: null },
  };
};

/** The public server answers, and Home has to do something first. */
const standing = (waits: LinkWaits): Linked => ({
  ...healthy(),
  state: 'down',
  waits,
  since: today(10, 35),
  lastSync: today(10, 34),
  nextCheck: waits === 'answer' ? NOW + MINUTE : null,
  inSync: false,
  minutes: minutes((ago) => ago > 7 ? 'up' : 'unknown'),
});

/** The public server answers, but nothing crosses. */
const stopped = (problem: LinkProblem): Linked => ({
  ...standing('answer'),
  waits: null,
  problem,
  nextCheck: problem === 'storage-full' || problem === 'failed'
    ? NOW + MINUTE
    : null,
});

const checking = (): Partial<Household> => ({
  link: { ...healthy(), checking: true, nextCheck: null },
});

const firstCheck = (): Partial<Household> => ({
  link: {
    ...healthy(),
    checking: true,
    nextCheck: null,
    lastSync: null,
    inSync: false,
    minutes: minutes(() => 'unknown'),
  },
  certificate: { state: 'waiting' },
});

const sending = (): Partial<Household> => ({
  link: { ...healthy(), inSync: false, nextCheck: NOW },
});

const restored = (): Partial<Household> => ({
  collections: collections().map((one) =>
    one.id === 'contacts' ? { ...one, shares: new Map() } : one
  ),
  devices: [
    {
      id: 'theo-tablet',
      name: "Theo's old iPad",
      kind: 'iphone',
      person: 'theo',
      lastSeen: Date.UTC(2026, 4, 17, 15),
    },
    ...devices(),
  ],
  recovery: {
    state: 'review',
    backupAt: Date.UTC(2026, 4, 18, 16),
    old: true,
    paired: true,
    waiting: false,
    lostDevices: 1,
    unrecoverable: [],
    differences: [
      {
        device: { id: 'jun-phone', name: "Jun's Pixel 8", kind: 'davx5' },
        person: ref('jun'),
        collection: {
          id: 'weekends',
          name: 'Family weekends',
          color: BLUE,
          contents: ['events'],
        },
        backup: 'write',
        away: 'read',
        now: 'read',
      },
      {
        device: {
          id: 'theo-laptop',
          name: "Theo's kitchen laptop",
          kind: 'thunderbird',
        },
        person: ref('theo'),
        collection: {
          id: 'contacts',
          name: 'Family contacts',
          color: GOLD,
          contents: ['contacts'],
        },
        backup: 'read',
        away: null,
        now: null,
      },
    ],
  },
});

/** Every state that a page can meet. */
export const scenarios: Record<string, () => Partial<Household>> = {
  everyday: () => ({}),
  down,
  reconnecting,
  checking,
  'first-check': firstCheck,
  sending,
  attention: () => ({
    link: {
      ...healthy(),
      since: today(10, 31),
      clockDifference: 2 * MINUTE,
      minutes: minutes((ago) => ago >= 12 && ago <= 25 ? 'down' : 'up'),
    },
    items: [withLate(concert(true))],
    unreadable: [unreadable()],
  }),
  undeletable: () => ({ items: undeletable() }),
  alike: () => ({
    items: [
      alike('titles', { title: 'Winter concert' }),
      alike('places', { place: 'Town hall' }),
      alike('notes', { details: [] }),
    ],
  }),
  'edit-to-deleted': () => ({ items: [deletedConcert()] }),
  local: localOnly,
  /** Added, and then nothing: the page was closed too early. */
  unconnected: () => ({ devices: [...devices(), ...unconnected()] }),
  'unconnected-local': () => ({
    ...localOnly(),
    devices: [...devices(), ...unconnected()],
  }),
  unsigned: () => ({ signature: 'none' }),
  unverified: () => ({ signature: 'unknown' }),
  'certificate-ends': () => ({ signature: 'ends' }),
  /** The address ends right after the phone has loaded the profile. */
  'short-again': () => ({ againMs: 500 }),
  'short-address': () => ({ profileMs: 1500 }),
  'unconnected-down': () => ({
    ...down(),
    devices: [...devices(), ...unconnected()],
  }),
  /** Set up again, and the public server does not know. */
  replaced: () => ({
    ...down(),
    devices: [...devices(), ...unconnected()],
    removals: [{
      ...oldTablet(),
      device: 'jun-old',
      name: "Jun's new iPhone",
      person: ref('jun'),
    }],
  }),
  /** The longest name that a server can have. */
  'long-name': () => ({
    publicName: `${`${'x'.repeat(60)}.`.repeat(4)}example`,
  }),
  first: () => ({
    ...localOnly(),
    people: [{ ...people[0] }],
    devices: [],
    collections: [
      collection('weekends', 'Family weekends', BLUE, ['events'], 'mara'),
      collection('contacts', "Mara's contacts", GOLD, ['contacts'], 'mara'),
    ],
    items: [],
  }),
  setup: () => ({
    ...localOnly(),
    setupDone: false,
    session: null,
    people: [],
    devices: [],
    collections: [],
    items: [],
    browsers: [],
  }),
  'signed-out': () => ({ session: null }),
  'unknown-installation': () => ({ installation: null }),
  paused: () => ({
    session: null,
    failures: 10,
    pausedUntil: today(10, 47),
  }),
  waiting: () => ({ certificate: { state: 'waiting' } }),
  failed: () => ({
    certificate: {
      state: 'failed',
      source: 'server',
      reason: null,
      validUntil: Date.UTC(2027, 0, 4, 17),
    },
  }),
  'no-certificate': () => ({
    certificate: {
      state: 'failed',
      source: 'server',
      reason: `DNS problem: NXDOMAIN ${HOSTILE}`,
      validUntil: null,
    },
  }),
  'unusable-certificate': () => ({
    certificate: {
      state: 'failed',
      source: 'server',
      reason: 'unusable',
      validUntil: Date.UTC(2027, 0, 4, 17),
    },
  }),
  'untrusted-certificate': () => ({
    certificate: {
      state: 'failed',
      source: 'server',
      reason: 'untrusted',
      validUntil: Date.UTC(2027, 0, 4, 17),
    },
  }),
  'local-no-certificate': () => ({
    ...localOnly(),
    certificate: expiredFiles,
  }),
  'expired-files': () => ({ certificate: expiredFiles }),
  'home-full': () => ({ isFull: true }),
  'home-full-link': () => ({ isFull: true, link: standing('space') }),
  nameless: () => ({
    nameless: 'weekends',
    collections: collections().map((one) =>
      one.id === 'weekends'
        ? { ...one, name: 'weekends-k3v9q2mt', color: null }
        : one
    ),
  }),
  'keys-left': () => ({ ...localOnly(), keysLeft: 2 }),
  'storage-full': () => ({
    link: {
      ...healthy(),
      inSync: false,
      problem: 'storage-full',
      clockDifference: -90_000,
    },
  }),
  'false-marks': () => ({ link: { ...healthy(), problem: 'false-marks' } }),
  'false-marks-down': () => {
    const base = down();
    const link = { ...base.link as Linked, problem: 'false-marks' as const };
    return { ...base, link };
  },
  'storage-full-down': () => ({ link: stopped('storage-full') }),
  version: () => ({ link: stopped('version') }),
  refused: () => ({ link: stopped('refused') }),
  'link-failed': () => ({ link: stopped('failed') }),
  'no-address': () => ({
    link: {
      ...healthy(),
      state: 'down',
      address: null,
      since: today(10, 35),
      lastSync: null,
      inSync: false,
      problem: 'no-address',
      minutes: minutes((ago) => ago > 7 ? 'unknown' : 'down'),
    },
  }),
  'wrong-server': () => {
    const base = down();
    return {
      ...base,
      link: {
        ...base.link as Linked,
        unanswered: false,
        problem: 'wrong-server',
      },
    };
  },
  'no-answer-long': () => {
    const base = down();
    return {
      ...base,
      link: {
        ...base.link as Linked,
        address: `a-very-long-name-of-a-rented-server-${
          'x'.repeat(60)
        }.example.com`,
      },
    };
  },
  'port-closed': () => ({
    certificate: {
      state: 'failed',
      source: 'server',
      reason: 'connection',
      validUntil: Date.UTC(2027, 0, 4, 17),
    },
  }),
  'certificate-unreachable': () => ({
    certificate: {
      state: 'failed',
      source: 'server',
      reason: 'transport',
      validUntil: null,
    },
  }),
  restarted: () => ({
    link: {
      ...healthy(),
      state: 'down',
      since: today(10, 35),
      lastSync: null,
      inSync: false,
      minutes: minutes((ago) => ago > 7 ? 'unknown' : 'down'),
    },
  }),
  asked: () => ({ asked: true, link: standing('answer') }),
  restored,
  'restored-waiting': () => {
    const base = restored();
    return {
      ...base,
      recovery: {
        ...base.recovery as Household['recovery'] & { state: 'review' },
        waiting: true,
        differences: [],
      },
    };
  },
  'restored-unpaired': () => {
    const base = restored();
    return {
      ...base,
      ...localOnly(),
      recovery: {
        ...base.recovery as Household['recovery'] & { state: 'review' },
        backupAt: null,
        old: false,
        paired: false,
        differences: [],
        lostDevices: 0,
      },
    };
  },
  unrecoverable: () => ({
    link: standing('decision'),
    recovery: {
      state: 'paused',
      backupAt: Date.UTC(2026, 4, 18, 16),
      old: true,
      paired: true,
      waiting: false,
      lostDevices: 0,
      unrecoverable: [{ id: 'lost', name: null, contents: null }],
      differences: [],
    },
  }),
  odd: () => ({
    people: [
      { ...people[0], name: `${'Maximiliana'.repeat(6)} ${HOSTILE}` },
      ...people.slice(1).map((one) => ({ ...one })),
    ],
    devices: devices().map((device) => ({
      ...device,
      name: `${HOSTILE}${'Phone'.repeat(20)}`,
      lastSeen: null,
    })),
    collections: collections().map((one, index) => ({
      ...one,
      name: `${HOSTILE} ${'Calendar'.repeat(12)}`,
      color: index % 2 ? '#ff00aa' : null,
    })),
    items: [...oddItems(), concert(true)],
    unreadable: [{ ...unreadable(), collection: null }],
  }),
  mixed,
  'shared-by-member': () => ({
    collections: collections().map((one) =>
      one.id === 'theo-events'
        ? { ...one, shares: new Map([['jun', 'read']]) }
        : one
    ),
  }),
  many: () => ({
    items: Array.from({ length: 45 }, (_, index) => ({
      ...concert(index < 14),
      id: `concert-${index}`,
    })),
  }),
};

export function makeHousehold(scenario: string, as?: string): Household {
  const make = scenarios[scenario];
  if (!make) throw new RangeError(`There is no scenario ${scenario}`);
  const household = { ...everyday(), ...make() };
  return as ? { ...household, session: as } : household;
}

export function itemRef(item: StoredItem, of: Household): ItemRef {
  const at = of.collections.find(({ id }) => id === item.collection);
  const content = item.versions.find(({ content }) => content)?.content;
  return {
    id: item.id,
    kind: item.kind ?? 'event',
    title: content?.title ?? null,
    date: content?.start?.date ?? content?.end?.date ?? null,
    collection: {
      id: item.collection,
      name: at?.name ?? 'Removed calendar',
      color: at?.color ?? null,
      contents: at?.contents ?? ['events'],
      removed: !at,
    },
    changedAt: item.versions[0].recordedAt,
  };
}
