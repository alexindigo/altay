// Home as the pages see it, in memory: enough behavior to use every page from start to end.
import {
  type AccessRow,
  type Attention,
  type Collection,
  type CollectionView,
  type ConflictItem,
  type Device,
  type DeviceSetup,
  type DeviceView,
  ERROR_STATUS,
  type ErrorCode,
  type Failure,
  type FieldName,
  type ItemView,
  type PersonRef,
  type PersonView,
  type Profile,
  type ProfileState,
  type Recovery,
  type RefusedEdit,
  type Removal,
  type Routes,
  type SignedIn,
  USERNAME,
  type Version,
} from '../../src/admin/types.ts';
import { firstDeletion } from '../../src/admin/deletion.ts';
import { cleanCode, newCode } from '../../src/admin/handover-code.ts';
import { cleanAddress, isPublicName } from '../../src/net/link-address.ts';
import type { Access } from '../../src/contract/revision.ts';
import {
  type Household,
  itemRef,
  type Member,
  NOW,
  type StoredCollection,
  type StoredDevice,
  type StoredItem,
} from './household.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** The longest words of the list, here and below. */
export const SETUP_CODE = 'amusement-chamomile-commodore-earthworm';
export const PASSWORD = 'example';
export const DEVICE_PASSWORD = 'commodore-earthworm-amusement-chamomile';

export class Refused extends Error {
  readonly failure: Failure;
  readonly status: number;
  constructor(
    error: ErrorCode,
    message: string,
    more: { field?: FieldName; retryAt?: number } = {},
  ) {
    super(message);
    this.failure = { error, message, ...more };
    this.status = ERROR_STATUS[error];
  }
}

type Handlers = {
  [K in keyof Routes]: (
    body: Routes[K]['request'],
    ...path: string[]
  ) => Routes[K]['answer'];
};

const labels = {
  iphone: 'iPhone',
  mac: 'Mac',
  davx5: 'Android phone',
  thunderbird: 'computer',
};

/** `now` is for what ends by itself. What the pages show has a fixed time, so that pictures stay the same. */
export function createHome(home: Household, now: () => number = () => NOW) {
  let count = 0;
  const newId = (what: string) => `${what}-${++count}`;
  /** Until when each can be fetched, by its code. */
  const profiles = new Map<string, { device: string; until: number }>();
  const states = new Map<string, ProfileState>();

  /** What a device was called before it was set up again. */
  const earlier = new Map<string, string>();
  function currentDevice(id: string): string {
    while (earlier.has(id)) id = earlier.get(id)!;
    return id;
  }
  const deviceNamed = (id: string) => find(home.devices, currentDevice(id));

  function find<T extends { id: string }>(list: T[], id: string): T {
    const found = list.find((one) => one.id === id);
    if (!found) throw new Refused('not_found', 'This does not exist any more.');
    return found;
  }

  function need(value: string | undefined, field: FieldName): string {
    const text = value?.trim();
    if (!text) throw new Refused('invalid', 'Fill this in.', { field });
    return text;
  }

  const ref = ({ id, name, username }: Member): PersonRef => ({
    id,
    name,
    username,
  });
  const personRef = (id: string) => ref(find(home.people, id));

  function rows(person: string): AccessRow[] {
    return home.collections.flatMap((one) => {
      const owned = one.owner === person;
      const access: Access | undefined = owned
        ? 'write'
        : one.shares.get(person);
      if (!access) return [];
      const { id, name, color, contents } = one;
      return [{ id, name, color, contents, access, owned }];
    }).sort((a, b) => Number(b.owned) - Number(a.owned));
  }

  const device = ({ person, ...rest }: StoredDevice): Device => ({
    ...rest,
    person: personRef(person),
  });
  const deviceView = (stored: StoredDevice): DeviceView => ({
    ...device(stored),
    collections: rows(stored.person),
  });

  const withSurroundings = <View extends { id: string }>(view: View) => ({
    ...view,
    link: home.link.state,
    profile: states.get(view.id) ?? null,
  });
  const myDevice = (id: string) =>
    find(
      home.devices.filter(({ person }) => person === me()),
      currentDevice(id),
    );

  function endProfile(device: string): null {
    for (const [code, one] of profiles) {
      if (one.device === device) profiles.delete(code);
    }
    const state = states.get(device);
    if (state) {
      states.set(device, { ...state, until: Math.min(state.until, now()) });
    }
    return null;
  }

  function newProfile({ id, kind }: StoredDevice): Profile | null {
    if (kind !== 'iphone' && kind !== 'mac') return null;
    endProfile(id);
    const code = newCode();
    const until = now() + (home.profileMs ?? 15 * MINUTE);
    home.profileMs = undefined;
    profiles.set(code, { device: id, until });
    states.set(id, { loaded: null, until });
    return { path: `/p/${code}`, until, ...signature() };
  }

  function signature(): Pick<Profile, 'signed' | 'verifiedUntil'> {
    const { signature } = home;
    if (signature === 'none') return { signed: false, verifiedUntil: null };
    if (signature === 'unknown') return { signed: true, verifiedUntil: null };
    const left = signature === 'ends' ? 1500 : 60 * DAY;
    return { signed: true, verifiedUntil: now() + left };
  }

  function renewProfile(one: StoredDevice, password: string): Profile {
    requireCertificate();
    if (password !== DEVICE_PASSWORD) {
      throw new Refused('invalid', 'This value cannot be used.', {
        field: 'password',
      });
    }
    const profile = newProfile(one);
    if (!profile) throw new Refused('not_found', 'This device has no profile.');
    return profile;
  }

  /** Until the public server confirms it, also when that only takes a moment. */
  function noteRemoval({ id, name, person }: StoredDevice): void {
    if (home.link.state === 'none') return;
    home.removals.push({
      device: id,
      name,
      person: personRef(person),
      removedAt: NOW,
    });
  }

  const removals = (): Removal[] =>
    home.removals.map((removal) => ({
      ...removal,
      again: home.devices.some(({ person, name }) =>
        person === removal.person.id && name === removal.name
      ),
    }));

  function requireCertificate(): void {
    if (deviceList().ready) return;
    throw new Refused(
      'no_certificate',
      'Home has no valid certificate yet. Wait for it, then add the device.',
    );
  }

  const handOut = (one: StoredDevice): DeviceSetup => ({
    device: device(one),
    password: DEVICE_PASSWORD,
    server: `https://${home.publicName}/`,
    profile: newProfile(one),
  });

  /** To people it is the same device, but it has another ID. */
  function setUpAgain(asked: string, old: StoredDevice): DeviceSetup {
    requireCertificate();
    if (old.id !== asked) {
      throw new Refused(
        'changed',
        'This has changed meanwhile. Look at it again before you decide.',
      );
    }
    if (old.lastSeen !== null) {
      throw new Refused('in_use', 'This device has connected already.');
    }
    endProfile(old.id);
    noteRemoval(old);
    const again = { ...old, id: newId('device') };
    earlier.set(old.id, again.id);
    home.devices = home.devices.map((one) => one === old ? again : one);
    return handOut(again);
  }

  const collection = (one: StoredCollection): Collection => ({
    id: one.id,
    name: one.name,
    color: one.color,
    contents: one.contents,
    owner: personRef(one.owner),
    people: one.shares.size + 1,
  });
  const collectionView = (one: StoredCollection): CollectionView => ({
    id: one.id,
    name: one.name,
    color: one.color,
    contents: one.contents,
    owner: personRef(one.owner),
    shares: [...one.shares].map(([id, access]) => ({
      person: personRef(id),
      access,
    })),
  });

  const personView = (one: Member): PersonView => ({
    ...ref(one),
    role: one.role,
    hasPassword: one.password !== null,
    devices: home.devices.filter(({ person }) => person === one.id)
      .map(device),
    collections: rows(one.id),
    owned: home.collections.filter(({ owner }) => owner === one.id)
      .map(collectionView),
  });

  const clockDifference = () =>
    home.link.state === 'none' ? null : home.link.clockDifference;

  function conflicts(): ConflictItem[] {
    return home.items.flatMap((item) => {
      const others = item.versions.filter((one) => one.state === 'competing');
      if (!others.length) return [];
      return [{
        ...itemRef(item, home),
        competing: others.length,
        ...firstDeletion(others),
      }];
    });
  }

  function refusedEdits(): RefusedEdit[] {
    return home.items.flatMap((item) =>
      item.versions.filter((one) => one.state === 'refused').map((one) => ({
        item: itemRef(item, home),
        version: one.id,
        time: one.content.start ?? one.content.end,
        refusedAt: one.recordedAt,
        deletedAt: one.deletedAt,
        person: one.person,
        device: one.device,
      }))
    );
  }

  const itemView = (item: StoredItem): ItemView => ({
    ...itemRef(item, home),
    versions: item.versions,
    otherDifferences: item.otherDifferences,
    clockDifference: clockDifference(),
  });

  function historyPage(cursor: string | null) {
    const from = Number(cursor ?? 0);
    const next = from + 25;
    return {
      items: home.items.slice(from, next).map((item) => itemRef(item, home)),
      next: next < home.items.length ? String(next) : null,
    };
  }

  function attention(): Attention[] {
    const all: Attention[] = [];
    const { certificate, link, recovery } = home;
    if (home.isFull) all.push({ kind: 'home-full' });
    const nameless = home.collections.find(({ id }) => id === home.nameless);
    if (nameless !== undefined) {
      const { id, name, color, contents } = nameless;
      const collection = { id, name, color, contents };
      all.push({ kind: 'nameless', collection });
    }
    if (home.keysLeft > 0) {
      all.push({ kind: 'keys', collections: home.keysLeft });
    }
    if (home.asked) all.push({ kind: 'unexpected-restore' });
    if (recovery.state !== 'none') {
      all.push({ kind: 'recovery', state: recovery.state });
    }
    if (link.state !== 'none' && link.problem) {
      all.push({ kind: 'link', problem: link.problem });
    }
    if (certificate.state === 'failed') {
      all.push({ kind: 'certificate', certificate });
    }
    all.push(
      ...conflicts().map((item) => ({
        kind: 'conflict' as const,
        item,
        clockDifference: clockDifference(),
      })),
      ...refusedEdits().map((edit) => ({ kind: 'refused' as const, edit })),
      ...home.unreadable.map((edit) => ({ kind: 'unreadable' as const, edit })),
      ...removals().map((removal) => ({
        kind: 'removal' as const,
        removal,
      })),
    );
    const difference = clockDifference() ?? 0;
    if (
      Math.abs(difference) > 60_000 &&
      !all.some(({ kind }) => kind === 'conflict')
    ) all.push({ kind: 'clocks', clockDifference: difference });
    return all;
  }

  function server() {
    const { publicName, link, certificate } = home;
    return { now: NOW, publicName, link, certificate };
  }

  function usableAddress(typed: string): string {
    const address = cleanAddress(typed);
    const refuse = (error: ErrorCode, message: string) => {
      throw new Refused(error, message, { field: 'address' });
    };
    if (address === null) {
      return refuse(
        'bad_address',
        'Enter an IP address or a name, without https:// and without a port.',
      );
    }
    if (isPublicName(address, home.publicName ?? '')) {
      return refuse(
        'public_name',
        'This is the public name. In your home network it leads to Home. Enter the address of the public server.',
      );
    }
    return address;
  }

  function deviceList() {
    return {
      devices: home.devices.map(device),
      removals: home.link.state === 'none' ? [] : removals(),
      ready: home.certificate.state === 'ready' ||
        (home.certificate.state === 'failed' &&
          home.certificate.validUntil !== null),
    };
  }

  function recovery(): Recovery {
    const now = home.recovery;
    if (now.state === 'none') return now;
    const { backupAt, old, paired } = now;
    if (now.state === 'paused') {
      const { unrecoverable } = now;
      return { state: 'paused', backupAt, old, paired, unrecoverable };
    }
    const { waiting, lostDevices, differences } = now;
    return {
      state: 'review',
      backupAt,
      old,
      paired,
      waiting,
      lostDevices,
      devices: home.devices.map(deviceView),
      differences: differences.map((difference) => ({
        ...difference,
        now: rows(difference.person.id)
          .find(({ id }) => id === difference.collection.id)?.access ??
          null,
      })),
    };
  }

  function signedIn(one: Member): SignedIn {
    home.session = one.id;
    return {
      state: 'signed-in',
      person: { ...ref(one), role: one.role },
      version: '1.0.0',
      installation: home.installation,
    };
  }

  function checkPause(): void {
    if (home.pausedUntil !== null && home.pausedUntil <= now()) {
      home.pausedUntil = null;
      home.failures = 0;
    }
    if (home.pausedUntil !== null) {
      throw new Refused('paused', 'There were too many tries. Wait a little.', {
        retryAt: home.pausedUntil,
      });
    }
  }
  /** The next try after ten wrong ones has to wait. */
  function failed(refusal: Refused): never {
    if (++home.failures >= 10) home.pausedUntil = now() + 15 * MINUTE;
    throw refusal;
  }

  function checkSetup(code: string): void {
    if (home.setupDone) {
      throw new Refused('setup_done', 'Altay is set up already. Sign in.');
    }
    checkPause();
    if (code === SETUP_CODE) return;
    failed(
      new Refused(
        'bad_code',
        'This is not the setup code from the log of Altay.',
        { field: 'code' },
      ),
    );
  }

  const me = () => home.session ?? '';

  function addPerson(
    { name, username, password }: Routes['POST /people']['request'],
    role: Member['role'],
  ): Member {
    need(name, 'name');
    if (!USERNAME.test(username)) {
      throw new Refused('invalid', 'This username cannot be used.', {
        field: 'username',
      });
    }
    if (home.people.some((one) => one.username === username)) {
      throw new Refused(
        'username_taken',
        'Someone has this username already.',
        { field: 'username' },
      );
    }
    const added = { id: newId('person'), name, username, role, password };
    home.people.push(added);
    return added;
  }

  function addCollection(
    { name, color, owner, contents }: Routes['POST /collections']['request'],
  ): StoredCollection {
    const added = {
      id: newId('collection'),
      name: need(name, 'name'),
      color,
      contents: [contents],
      owner,
      shares: new Map<string, Access>(),
    };
    home.collections.push(added);
    return added;
  }

  function shareOf(id: string, person: string): StoredCollection {
    const one = find(home.collections, id);
    find(home.people, person);
    if (one.owner === person) {
      throw new Refused('is_owner', 'The owner always has access.');
    }
    return one;
  }

  const handlers: Handlers = {
    'GET /session': () => {
      if (!home.setupDone) return { state: 'setup' };
      const one = home.people.find(({ id }) => id === home.session);
      return one ? signedIn(one) : { state: 'signed-out' };
    },
    'POST /session': ({ username, password }) => {
      checkPause();
      const one = home.people.find((person) => person.username === username);
      if (!one || one.password === null || one.password !== password) {
        return failed(
          new Refused(
            'bad_login',
            'The username or the password is wrong.',
          ),
        );
      }
      home.failures = 0;
      return signedIn(one);
    },
    'DELETE /session': () => {
      home.session = null;
      return null;
    },
    'POST /setup/code': ({ code }) => {
      checkSetup(code);
      return null;
    },
    'POST /setup': ({ code, person, calendar }) => {
      checkSetup(code);
      need(calendar.name, 'name');
      const admin = addPerson(person, 'admin');
      addCollection({ ...calendar, owner: admin.id, contents: 'events' });
      addCollection({
        name: `${person.name}'s contacts`,
        color: '#b96b16',
        owner: admin.id,
        contents: 'contacts',
      });
      home.setupDone = true;
      return signedIn(admin);
    },
    'GET /my/devices': () =>
      home.devices.filter(({ person }) => person === me())
        .map(({ person: _, ...rest }) => rest),
    'GET /my/devices/:device': (_, id) => {
      const { person, ...rest } = myDevice(id);
      return withSurroundings({ ...rest, collections: rows(person) });
    },
    'POST /my/devices/:device/setup': (_, id) => setUpAgain(id, myDevice(id)),
    'POST /my/devices/:device/profile': ({ password }, id) =>
      renewProfile(myDevice(id), password),
    'DELETE /my/devices/:device/profile': (_, id) =>
      endProfile(myDevice(id).id),
    'GET /my/collections': () => rows(me()),
    'PUT /my/password': ({ current, next }) => {
      const one = find(home.people, me());
      if (one.password !== current) {
        failed(
          new Refused('bad_password', 'The current password is wrong.', {
            field: 'current',
          }),
        );
      }
      need(next, 'next');
      one.password = next;
      home.browsers = home.browsers.filter(({ current }) => current);
      return null;
    },
    'GET /my/sessions': () => home.browsers,
    'DELETE /my/sessions/:browser': (_, id) => {
      find(home.browsers, id);
      return home.browsers = home.browsers.filter((one) => one.id !== id);
    },
    'GET /overview': () => {
      const all = attention();
      return {
        now: NOW,
        publicName: home.publicName,
        link: home.link,
        attention: all.slice(0, 10),
        attentionTotal: all.length,
        devices: home.devices.slice(0, 5).map(device),
        people: home.people.length,
      };
    },
    'GET /people': () =>
      home.people.map((one) => ({
        ...ref(one),
        role: one.role,
        devices: home.devices.filter(({ person }) => person === one.id).length,
      })),
    'POST /people': (body) => {
      const added = addPerson(body, 'member');
      const first = body.name.split(' ')[0];
      addCollection({
        name: `${first}'s calendar`,
        color: '#226cd3',
        owner: added.id,
        contents: 'events',
      });
      addCollection({
        name: `${first}'s contacts`,
        color: '#b96b16',
        owner: added.id,
        contents: 'contacts',
      });
      return personView(added);
    },
    'GET /people/:person': (_, id) => personView(find(home.people, id)),
    'PATCH /people/:person': ({ name, password }, id) => {
      const one = find(home.people, id);
      if (name !== undefined) one.name = need(name, 'name');
      if (password !== undefined) {
        need(password, 'password');
        one.password = password;
      }
      return personView(one);
    },
    'DELETE /people/:person': ({ handOver }, id) => {
      const one = find(home.people, id);
      if (one.role === 'admin') {
        throw new Refused('last_admin', 'The only admin cannot be removed.');
      }
      for (const { collection: given, owner } of handOver) {
        const moved = find(home.collections, given);
        find(home.people, owner);
        moved.owner = owner;
        moved.shares.delete(owner);
      }
      home.people = home.people.filter((other) => other !== one);
      home.devices = home.devices.filter(({ person }) => person !== id);
      home.collections = home.collections.filter(({ owner }) => owner !== id);
      for (const { shares } of home.collections) shares.delete(id);
      return null;
    },
    'GET /devices': deviceList,
    'POST /devices': ({ person, name, kind }) => {
      requireCertificate();
      const owner = find(home.people, person);
      const added: StoredDevice = {
        id: newId('device'),
        name: name || `${owner.name.split(' ')[0]}'s ${labels[kind]}`,
        kind,
        person,
        lastSeen: null,
      };
      home.devices.push(added);
      return handOut(added);
    },
    'GET /devices/:device': (_, id) =>
      withSurroundings(deviceView(deviceNamed(id))),
    'POST /devices/:device/setup': (_, id) => setUpAgain(id, deviceNamed(id)),
    'POST /devices/:device/profile': ({ password }, id) =>
      renewProfile(find(home.devices, id), password),
    'DELETE /devices/:device/profile': (_, id) =>
      endProfile(find(home.devices, id).id),
    'PATCH /devices/:device': ({ name }, id) => {
      const one = deviceNamed(id);
      one.name = need(name, 'name');
      return withSurroundings(deviceView(one));
    },
    'DELETE /devices/:device': (_, id) => {
      const one = deviceNamed(id);
      home.devices = home.devices.filter((other) => other !== one);
      endProfile(one.id);
      noteRemoval(one);
      return deviceList();
    },
    'GET /collections': () => home.collections.map(collection),
    'POST /collections': (body) => {
      find(home.people, body.owner);
      return collectionView(addCollection(body));
    },
    'GET /collections/:id': (_, id) =>
      collectionView(find(home.collections, id)),
    'PATCH /collections/:id': ({ name, color }, id) => {
      const one = find(home.collections, id);
      if (name !== undefined) one.name = need(name, 'name');
      if (color !== undefined) one.color = color;
      const isChanged = name !== undefined || color !== undefined;
      if (isChanged && home.nameless === one.id) home.nameless = null;
      return collectionView(one);
    },
    'DELETE /collections/:id': (_, id) => {
      const one = find(home.collections, id);
      home.collections = home.collections.filter((other) => other !== one);
      return null;
    },
    'POST /collections/:id/key': (_, id) =>
      collectionView(find(home.collections, id)),
    'PUT /collections/:id/shares/:person': ({ access }, id, person) => {
      const one = shareOf(id, person);
      one.shares.set(person, access);
      return collectionView(one);
    },
    'DELETE /collections/:id/shares/:person': (_, id, person) => {
      const one = shareOf(id, person);
      one.shares.delete(person);
      return collectionView(one);
    },
    'GET /conflicts': () => ({
      conflicts: conflicts(),
      refused: refusedEdits(),
      unreadable: home.unreadable,
      recent: historyPage(null),
    }),
    'GET /history': (_, cursor) => historyPage(cursor),
    'GET /items/:item': (_, id) => itemView(find(home.items, id)),
    'POST /items/:item/restore': ({ version, seen }, id) => {
      const item = find(home.items, id);
      const now = item.versions.filter(({ state }) =>
        state === 'shown' || state === 'competing'
      );
      if (now.map((one) => one.id).join() !== seen.join()) {
        throw new Refused(
          'changed',
          'Someone changed this meanwhile. Look at the versions again.',
        );
      }
      const chosen = find(item.versions, version);
      if (!chosen.content) {
        throw new Refused('invalid', 'A deletion cannot be restored.');
      }
      item.versions = [
        {
          id: newId('version'),
          state: 'shown',
          recordedBy: 'home',
          recordedAt: NOW,
          content: chosen.content,
        },
        ...item.versions.flatMap((one): Version[] => {
          if (one === chosen && one.state === 'refused') return [];
          return one.state === 'refused' ? [one] : [{
            id: one.id,
            state: 'replaced',
            recordedBy: one.recordedBy,
            recordedAt: one.recordedAt,
            content: one.content,
          }];
        }),
      ];
      item.otherDifferences = false;
      return itemView(item);
    },
    'DELETE /items/:item/refused/:version': (_, id, version) => {
      const item = find(home.items, id);
      const edit = find(
        item.versions.filter(({ state }) => state === 'refused'),
        version,
      );
      item.versions = item.versions.filter((one) => one !== edit);
      return null;
    },
    'GET /unreadable/:edit': (_, id) => find(home.unreadable, id),
    'POST /unreadable/:edit/checked': (_, id) => {
      const edit = find(home.unreadable, id);
      home.unreadable = home.unreadable.filter((one) => one !== edit);
      return null;
    },
    'GET /server': server,
    'POST /server': ({ code, address }) => {
      const refusals: Record<string, [ErrorCode, string]> = {
        'another-server': [
          'wrong_server',
          'Another server answers at this address.',
        ],
        expired: ['pairing_expired', 'This code no longer works.'],
        taken: ['server_taken', 'This server is already paired.'],
        unreachable: [
          'server_unreachable',
          'The public server does not answer.',
        ],
      };
      if (Object.hasOwn(refusals, code)) throw new Refused(...refusals[code]);
      if (code.length < 20) {
        throw new Refused(
          'bad_pairing_code',
          'This is not a whole pairing code. Copy everything between the lines of the log.',
          { field: 'code' },
        );
      }
      home.link = {
        state: 'up',
        address: usableAddress(address),
        port: 8443,
        unanswered: false,
        since: NOW,
        checking: true,
        nextCheck: null,
        lastSync: null,
        inSync: false,
        problem: null,
        waits: null,
        clockDifference: 0,
        minutes: Array.from(
          { length: 30 },
          (_, index) => index === 29 ? 'up' : 'unknown',
        ),
      };
      home.certificate = { state: 'waiting' };
      return server();
    },
    'PUT /server/address': ({ address }) => {
      if (home.link.state === 'none') {
        throw new Refused('not_paired', 'There is no public server.');
      }
      home.link = {
        ...home.link,
        address: usableAddress(address),
        unanswered: false,
        state: 'up',
        problem: null,
      };
      return server();
    },
    'POST /server/check': () => {
      if (home.link.state === 'none') {
        throw new Refused('not_paired', 'There is no public server.');
      }
      if (home.link.state === 'up') {
        home.link = {
          ...home.link,
          checking: false,
          lastSync: NOW,
          nextCheck: NOW + 5 * MINUTE,
        };
      }
      return server();
    },
    'DELETE /server': () => {
      if (home.link.state === 'none') {
        throw new Refused('not_paired', 'There is no public server.');
      }
      home.link = { state: 'none' };
      home.asked = false;
      home.removals = [];
      home.certificate = { state: 'none' };
      return server();
    },
    'GET /recovery': recovery,
    'POST /recovery/accept-loss': () => {
      if (home.recovery.state === 'paused') {
        home.recovery = {
          ...home.recovery,
          state: 'review',
          unrecoverable: [],
        };
      }
      return recovery();
    },
    'GET /settings': () => home.settings,
    'PUT /settings': ({ conflictDays }) => {
      if (!Number.isInteger(conflictDays) || conflictDays < 1) {
        throw new Refused(
          'invalid',
          'Use a whole number of days, at least 1.',
          {
            field: 'conflictDays',
          },
        );
      }
      const moved = (conflictDays - home.settings.conflictDays) * DAY;
      home.settings = { conflictDays };
      for (const item of home.items) {
        item.versions = item.versions.map((one) =>
          'deletedAt' in one && one.deletedAt !== null
            ? { ...one, deletedAt: one.deletedAt + moved }
            : one
        ).filter((one) =>
          !('deletedAt' in one) || one.deletedAt === null || one.deletedAt > NOW
        );
      }
      return home.settings;
    },
    'POST /recovery/confirm': () => {
      if (home.asked) {
        home.asked = false;
        home.recovery = {
          state: 'review',
          backupAt: null,
          old: false,
          paired: true,
          waiting: false, // Nothing is exchanged here.
          lostDevices: 0,
          unrecoverable: [],
          differences: [],
        };
      }
      return recovery();
    },
    'POST /recovery/finish': () => {
      if (home.recovery.state !== 'review' || home.recovery.waiting) {
        throw new Refused(
          'not_ready',
          'Changes are still coming back from the public server. Try again when they have arrived.',
        );
      }
      return home.recovery = { state: 'none' };
    },
  };

  const forAnyone = ['/session', '/setup'];

  /** Who may use a route: the same rule that the real Home has. */
  function admit(pattern: string): void {
    if (forAnyone.some((path) => pattern.startsWith(path))) return;
    const one = home.people.find(({ id }) => id === home.session);
    if (!one) throw new Refused('signed_out', 'Sign in again.');
    if (one.role !== 'admin' && !pattern.startsWith('/my/')) {
      throw new Refused('admin_only', 'Only the admin can do this.');
    }
  }

  const compiled = Object.entries(handlers).map(([route, handle]) => {
    const [method, pattern] = route.split(' ');
    const match = new RegExp(`^${pattern.replace(/:[a-z]+/g, '([^/]+)')}$`);
    return { method, pattern, match, handle };
  });

  return {
    home,
    answer(method: string, url: URL, body: unknown): unknown {
      for (const route of compiled) {
        const found = route.method === method && route.match.exec(url.pathname);
        if (!found) continue;
        admit(route.pattern);
        const path = found.slice(1).map(decodeURIComponent);
        const cursor = url.searchParams.get('cursor');
        return (route.handle as (body: unknown, ...path: string[]) => unknown)(
          body,
          ...path,
          ...cursor ? [cursor] : [],
        );
      }
      throw new Refused('not_found', 'There is no such route.');
    },
    now,
    /** An app on this device signs in, at Home or at the public server. */
    seen(id: string): void {
      find(home.devices, id).lastSeen = now();
    },
    /** Again for a few minutes after the first time, because a browser may ask twice. */
    profile(typed: string): string | null {
      const found = profiles.get(cleanCode(typed) ?? '');
      if (!found || found.until <= now()) return null;
      if (!states.get(found.device)?.loaded) {
        found.until = Math.min(
          found.until,
          now() + (home.againMs ?? 5 * MINUTE),
        );
        states.set(found.device, { loaded: now(), until: found.until });
      }
      return '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict/></plist>\n';
    },
  };
}

export type Home = ReturnType<typeof createHome>;
