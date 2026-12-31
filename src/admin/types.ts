// The web API of Home, version 1: every request and answer under `/api/v1/`. Only Home serves it.
//
// | #  | Route                              | Who     | Request          | Answer        | Own errors                                  |
// |----|------------------------------------|---------|------------------|---------------|---------------------------------------------|
// | 1  | GET    /session                    | Anyone  |                  | SessionState  |                                             |
// | 2  | POST   /session                    | Anyone  | SignIn           | SignedIn      | bad_login, paused, setup_needed             |
// | 3  | DELETE /session                    | Person  |                  | null          |                                             |
// | 4  | POST   /setup/code                 | Anyone  | SetupCode        | null          | bad_code, paused, setup_done                |
// | 5  | POST   /setup                      | Anyone  | Setup            | SignedIn      | bad_code, paused, setup_done                |
// | 6  | GET    /my/devices                 | Person  |                  | MyDevice[]    |                                             |
// | 7  | GET    /my/devices/:device         | Person  |                  | MyDevicePage  | not_found                                   |
// | 50 | POST   /my/devices/:device/setup   | Person  |                  | DeviceSetup   | not_found, changed, in_use, no_certificate  |
// | 51 | POST   /my/devices/:device/profile | Person  | RenewProfile     | Profile       | not_found, no_certificate                   |
// | 52 | DELETE /my/devices/:device/profile | Person  |                  | null          | not_found                                   |
// | 8  | GET    /my/collections             | Person  |                  | AccessRow[]   |                                             |
// | 9  | PUT    /my/password                | Person  | NewPassword      | null          | bad_password, paused                        |
// | 10 | GET    /my/sessions                | Person  |                  | Browser[]     |                                             |
// | 11 | DELETE /my/sessions/:browser       | Person  |                  | Browser[]     | not_found                                   |
// | 12 | GET    /overview                   | Admin   |                  | Overview      |                                             |
// | 13 | GET    /people                     | Admin   |                  | Person[]      |                                             |
// | 14 | POST   /people                     | Admin   | NewPerson        | PersonView    | username_taken                              |
// | 15 | GET    /people/:person             | Admin   |                  | PersonView    | not_found                                   |
// | 16 | PATCH  /people/:person             | Admin   | PersonChange     | PersonView    | not_found                                   |
// | 17 | DELETE /people/:person             | Admin   | RemovePerson     | null          | not_found, last_admin                       |
// | 18 | GET    /devices                    | Admin   |                  | DeviceList    |                                             |
// | 19 | POST   /devices                    | Admin   | NewDevice        | DeviceSetup   | no_certificate                              |
// | 20 | GET    /devices/:device            | Admin   |                  | DevicePage    | not_found                                   |
// | 21 | PATCH  /devices/:device            | Admin   | DeviceChange     | DevicePage    | not_found                                   |
// | 22 | DELETE /devices/:device            | Admin   |                  | DeviceList    | not_found                                   |
// | 53 | POST   /devices/:device/setup      | Admin   |                  | DeviceSetup   | not_found, changed, in_use, no_certificate  |
// | 23 | POST   /devices/:device/profile    | Admin   | RenewProfile     | Profile       | not_found, no_certificate                   |
// | 24 | DELETE /devices/:device/profile    | Admin   |                  | null          | not_found                                   |
// | 25 | GET    /collections                | Admin   |                  | Collection[]  |                                             |
// | 26 | POST   /collections                | Admin   | NewCollection    | CollectionView|                                             |
// | 27 | GET    /collections/:id            | Admin   |                  | CollectionView| not_found                                   |
// | 28 | PATCH  /collections/:id            | Admin   | CollectionChange | CollectionView| not_found                                   |
// | 29 | DELETE /collections/:id            | Admin   |                  | null          | not_found                                   |
// | 30 | POST   /collections/:id/key        | Admin   |                  | CollectionView| not_found                                   |
// | 31 | PUT    /collections/:id/shares/:person    | Admin | ShareChange | CollectionView| not_found, is_owner                         |
// | 32 | DELETE /collections/:id/shares/:person    | Admin |             | CollectionView| not_found, is_owner                         |
// | 33 | GET    /conflicts                  | Admin   |                  | Conflicts     |                                             |
// | 34 | GET    /history?cursor=            | Admin   |                  | HistoryPage   |                                             |
// | 35 | GET    /items/:item                | Admin   |                  | ItemView      | not_found                                   |
// | 36 | POST   /items/:item/restore        | Admin   | RestoreVersion   | ItemView      | not_found, changed, collection_removed      |
// | 37 | GET    /unreadable/:edit           | Admin   |                  | UnreadableEdit| not_found                                   |
// | 38 | POST   /unreadable/:edit/checked   | Admin   |                  | null          | not_found                                   |
// | 39 | GET    /server                     | Admin   |                  | Server        |                                             |
// | 40 | POST   /server                     | Admin   | PairServer       | Server        | bad_pairing_code, pairing_expired,          |
// |    |                                    |         |                  |               | server_taken, already_paired,               |
// |    |                                    |         |                  |               | server_unreachable, server_version,         |
// |    |                                    |         |                  |               | wrong_server, bad_address, public_name,     |
// |    |                                    |         |                  |               | own_address                                 |
// | 49 | PUT    /server/address             | Admin   | ServerAddress    | Server        | not_paired, bad_address, public_name,       |
// |    |                                    |         |                  |               | own_address                                 |
// | 50 | POST   /server/check               | Admin   |                  | Server        | not_paired                                  |
// | 41 | DELETE /server                     | Admin   | RemoveServer     | Server        | not_paired                                  |
// | 42 | GET    /recovery                   | Admin   |                  | Recovery      |                                             |
// | 43 | POST   /recovery/accept-loss       | Admin   | AcceptLoss       | Recovery      | changed                                     |
// | 44 | POST   /recovery/finish            | Admin   |                  | Recovery      | not_ready                                   |
// | 48 | POST   /recovery/confirm           | Admin   |                  | Recovery      |                                             |
// | 45 | GET    /settings                   | Admin   |                  | Settings      |                                             |
// | 46 | PUT    /settings                   | Admin   | Settings         | Settings      |                                             |
// | 47 | DELETE /items/:item/refused/:version      | Admin |             | null          | not_found                                   |
//
// Beside them there is one address that is not under `/api/v1/` and needs no session: `GET /p/<code>`, the profile of
// `Profile`. See `handover.ts`.
//
// Rules for all routes:
//
// - Requests and answers are JSON in UTF-8. `null` is sent as status 204 without a body. Creating something answers
//   201, anything else 200. Every answer has `Cache-Control: no-store`.
// - A failed request answers `Failure` with the status in `ERROR_STATUS`. Any route can also fail with
//   `bad_request`, `invalid`, `bad_origin`, `storage_full` and `internal`; every route that is not for anyone with
//   `signed_out`; every route for an admin with `admin_only`.
// - "Person" is anyone who is signed in, and the answer then only has what is theirs: no other person's name,
//   device, or calendar, also not who owns or shares a calendar. Something of another person is `not_found`, as if
//   it did not exist.
// - The session is a cookie (`HttpOnly`, `SameSite=Strict`). Every POST, PUT, PATCH and DELETE needs an `Origin` that
//   is the server itself.
// - Names, titles, notes and error texts can come from other people's apps. They are plain text, never markup.
// - Times are milliseconds since 1970 by Home's clock. Lists are in the order in which they are shown.
import type { Id } from '../contract/ids.ts';
import type { Access } from '../contract/revision.ts';

export type Timestamp = number;

// Errors

export type Failure = {
  error: ErrorCode;
  /** Plain English for the person who asked. No internal IDs, and no secrets. */
  message: string;
  /** The part of the request that is wrong. Only with `invalid` and the errors about one field. */
  field?: FieldName;
  /** Only with `paused`: when to try again. */
  retryAt?: Timestamp;
};

/** The names that parts of a request have in the types below. */
export type FieldName =
  | 'address'
  | 'code'
  | 'color'
  | 'conflictDays'
  | 'contents'
  | 'current'
  | 'handOver'
  | 'kind'
  | 'name'
  | 'next'
  | 'owner'
  | 'password'
  | 'person'
  | 'username';

export type ErrorCode = keyof typeof ERROR_STATUS;

export const ERROR_STATUS = {
  /** Not JSON, or not the expected shape. A mistake of the page, not of the person. */
  bad_request: 400,
  /** A value cannot be used. `field` says which one. */
  invalid: 400,
  signed_out: 401,
  /** Wrong username or password. It does not say which, also when the person has no web password. */
  bad_login: 401,
  /** The change came from another website. */
  bad_origin: 403,
  admin_only: 403,
  /** The setup code is wrong. */
  bad_code: 403,
  /** The current web password is wrong. */
  bad_password: 403,
  not_found: 404,
  /** Nobody has been set up yet. */
  setup_needed: 409,
  setup_done: 409,
  username_taken: 409,
  last_admin: 409,
  /** The owner always has access, and it cannot be changed. */
  is_owner: 409,
  /** It was changed meanwhile. Read it again before deciding. */
  changed: 409,
  collection_removed: 409,
  /** Home has no valid certificate, so no app could connect. */
  no_certificate: 409,
  /** Home has seen the device, so its password stays. */
  in_use: 409,
  /** This is not a whole pairing code. */
  bad_pairing_code: 400,
  /** Neither an IP address nor a name. */
  bad_address: 400,
  /** The public name, which leads to Home in the home network. So it does not say where the public server is. */
  public_name: 400,
  /** Home reaches itself there. */
  own_address: 400,
  /** Wrong, too old, or tried too often: a fresh code is needed. */
  pairing_expired: 409,
  /** That public server belongs to another Home, or to this one from before a restore. */
  server_taken: 409,
  already_paired: 409,
  not_paired: 409,
  server_unreachable: 502,
  /** Another one than the one that made the code. Or it has made itself a new key since then. */
  wrong_server: 502,
  /** The public server runs a version that does not fit. */
  server_version: 502,
  /** The restore still waits for the public server, or for a decision. */
  not_ready: 409,
  /** Too many wrong tries. `retryAt` says when to go on. */
  paused: 429,
  storage_full: 507,
  internal: 500,
} as const;

// Signing in and first setup

export type Role = 'admin' | 'member';

export type SessionState =
  /** The first admin has to be made with the code from the log. */
  | { state: 'setup' }
  | { state: 'signed-out' }
  | SignedIn;

export type SignedIn = {
  state: 'signed-in';
  person: { id: Id; name: string; username: string; role: Role };
  /** Of the running program, such as `1.0.0`. */
  version: string;
  /** Decides which commands the pages show. `null` when it is not known. */
  installation: Installation | null;
};

export const INSTALLATIONS = ['compose', 'docker', 'service'] as const;
export type Installation = typeof INSTALLATIONS[number];

export type SignIn = { username: string; password: string };

/** Checks the code without using it up, so that a mistake shows at the first step. */
export type SetupCode = { code: string };

/** Everything at once: either the household exists afterwards, or nothing has changed. */
export type Setup = {
  code: string;
  person: { name: string; username: string; password: string };
  /** The first events calendar. An address book is made with it. */
  calendar: { name: string; color: Color };
};

/** Ends every other session of this person. The present one goes on. */
export type NewPassword = { current: string; next: string };

/** One signed-in browser. */
export type Browser = {
  id: Id;
  /** Made from what the browser says about itself, such as `Firefox on Linux`. */
  name: string;
  lastUsed: Timestamp;
  /** The browser that asks. */
  current: boolean;
};

// Calendars and address books

/** `#rrggbb` in lower case. Apps can choose any color, not only the ones that the pages offer. */
export type Color = string;

/**
 * What a collection is for. An address book has contacts. A calendar that an app made can be for several kinds, so
 * collections have a list: at least one, in this order. `notes` are journal entries.
 */
export type Contents = 'events' | 'tasks' | 'notes' | 'contacts';

/** The pages make calendars for one kind only, because some apps cannot show more. */
export type NewContents = Exclude<Contents, 'notes'>;

/** What one person or one device may use. */
export type AccessRow = {
  id: Id;
  name: string;
  color: Color | null;
  contents: Contents[];
  access: Access;
  /** It belongs to this person. */
  owned: boolean;
};

export type CollectionRef = {
  id: Id;
  name: string;
  color: Color | null;
  contents: Contents[];
};

export type Collection = CollectionRef & {
  owner: PersonRef;
  /** How many people have access, with the owner. */
  people: number;
};

export type CollectionView = CollectionRef & {
  owner: PersonRef;
  /** Everyone else who has access. */
  shares: Share[];
};

export type Share = { person: PersonRef; access: Access };

/** Only the owner has access at first. */
export type NewCollection = {
  name: string;
  color: Color;
  owner: Id;
  contents: NewContents;
};

export type CollectionChange = { name?: string; color?: Color };

/** For all devices of that person. Also changes access that they have already. */
export type ShareChange = { access: Access };

// People

export type PersonRef = { id: Id; name: string; username: string };

export type Person = PersonRef & {
  role: Role;
  /** How many devices they have. */
  devices: number;
};

export type PersonView = PersonRef & {
  role: Role;
  /** They can sign in to the pages. */
  hasPassword: boolean;
  devices: Device[];
  collections: AccessRow[];
  /** The `owned` ones again, with everyone who loses them when the person is removed. */
  owned: CollectionView[];
};

/**
 * A new person is a member and gets one events calendar and one address book.
 * Without a web password they cannot sign in to the pages.
 */
export type NewPerson = {
  name: string;
  /** See `USERNAME`. It cannot be changed later. */
  username: string;
  password: string | null;
};

/**
 * `password` sets a new web password, for a person who forgot theirs or never had one, and ends all their sessions.
 * It is `invalid` for the admin who asks: their own needs the present one, with route 9.
 */
export type PersonChange = { name?: string; password?: string };

/**
 * Removes the person, their devices and every collection that they own, also shared ones, except those in `handOver`.
 * These go to the new owner, and everyone else keeps their access. All in one transaction. `invalid` with the field
 * `handOver` when a collection is not theirs or the new owner is the same person or does not exist.
 */
export type RemovePerson = { handOver: { collection: Id; owner: Id }[] };

/** At least one character, no spaces and no `@`. A `:` or `/` would break the password or the address in apps. */
export const USERNAME = /^[^\s@:/\p{Cc}]+$/u;

/** The longest name of a person, a device, a calendar or an address book, and the longest username, in characters. */
export const MAX_NAME = 200;

// Devices

/** How it was set up. It decides the steps, the icon and the name of the app. */
export type DeviceKind = 'iphone' | 'mac' | 'davx5' | 'thunderbird';

export type MyDevice = {
  id: Id;
  name: string;
  kind: DeviceKind;
  /** The last request to Home or to the public server, which tells Home about it. */
  lastSeen: Timestamp | null;
};

export type MyDeviceView = MyDevice & { collections: AccessRow[] };

export type Device = MyDevice & { person: PersonRef };

export type DeviceView = Device & { collections: AccessRow[] };

export type Surroundings = {
  /**
   * The public server tells Home when a device signs in there. While it is `down`, a device that was never seen may be in
   * use all the same.
   */
  link: Link['state'];
  /** `null`: it had none, or that was more than an hour ago, or before Home started. */
  profile: ProfileState | null;
};
export type DevicePage = DeviceView & Surroundings;
export type MyDevicePage = MyDeviceView & Surroundings;

export type DeviceList = {
  devices: Device[];
  /** Removed at Home, but the public server has not confirmed it yet. Always empty without a public server. */
  removals: Removal[];
  /** `false` while Home has no valid certificate. Adding a device then fails with `no_certificate`. */
  ready: boolean;
};

export type Removal = {
  device: Id;
  name: string;
  person: PersonRef;
  removedAt: Timestamp;
  /** The person has a device with this name again: it was set up again, so only the old password waits for its end. */
  again: boolean;
};

export type NewDevice = {
  person: Id;
  /** Empty or missing: made from the person's name and the kind. */
  name?: string;
  kind: DeviceKind;
};

/** Sent once. Home does not keep the password in readable form and cannot show it again. */
export type DeviceSetup = {
  device: Device;
  /** Four words, separated by hyphens, in lower case. */
  password: string;
  /** What to enter in the app, such as `https://sync.example.com/`. */
  server: string;
  /** For an iPhone or a Mac. */
  profile: Profile | null;
};

/**
 * A configuration profile with both accounts and the password, of type `application/x-apple-aspen-config`. Whoever has
 * the address gets it without signing in, so that it reaches a phone on which nobody has signed in. Home keeps it in
 * memory only. A device has one address at a time.
 */
export type Profile = {
  /** Such as `/p/bdkm-rtwx-hjqs`. */
  path: string;
  /**
   * The latest end, 15 minutes after it was made. It ends before that 5 minutes after the first request, because a
   * browser may ask twice, and with route 24 or 52.
   */
  until: Timestamp;
  /**
   * With the certificate of Home, so iOS shows its public name. `false`: Home has none that phones accept. iOS then says
   * that the profile is not signed, and it works all the same.
   */
  signed: boolean;
  /**
   * Until when iOS knows whose signature that is, as far as Home can tell: the end of its certificate. `null`: not signed,
   * or no authority that the system knows has signed the certificate. iOS then says that the profile is not verified,
   * unless the authority was installed on the phone.
   */
  verifiedUntil: Timestamp | null;
};

/** What became of the latest `Profile` of a device. Without its path, because that is only for whoever set it up. */
export type ProfileState = {
  /** When something first asked for it. */
  loaded: Timestamp | null;
  /** The end of its address, also when that is over. */
  until: Timestamp;
};

/** Another address, for whoever still has the password from `DeviceSetup`: `invalid` if it is not that of the device. */
export type RenewProfile = { password: string };

export type DeviceChange = { name: string };

// Overview and the public server

export type Overview = {
  now: Timestamp;
  /** The one name that apps use at home and away, without `https://`. */
  publicName: string | null;
  link: Link;
  /** The most urgent first, at most 10. */
  attention: Attention[];
  /** How many there are in all. */
  attentionTotal: number;
  /** At most 5, the ones seen last. */
  devices: Device[];
  people: number;
};

export type Attention =
  /**
   * Somebody may have had the removed public server, and so many collections still have a key that it knew. Home tries
   * again by itself, and it ends when all have a new one.
   */
  | { kind: 'keys'; collections: number }
  /** No room on the disk of Home: new changes are refused, and only deletions still work. It ends by itself. */
  | { kind: 'home-full' }
  /**
   * A calendar or address book has lost its name and color, and apps cannot read their list of calendars. It ends when it
   * gets a name. `name` is only the last part of its address then.
   */
  | { kind: 'nameless'; collection: CollectionRef }
  | { kind: 'conflict'; item: ConflictItem; clockDifference: number | null }
  | { kind: 'refused'; edit: RefusedEdit }
  | { kind: 'unreadable'; edit: UnreadableEdit }
  | { kind: 'removal'; removal: Removal }
  | { kind: 'certificate'; certificate: Certificate & { state: 'failed' } }
  | { kind: 'link'; problem: LinkProblem }
  /** More than 60 seconds, without a conflict in this list that says so already. */
  | { kind: 'clocks'; clockDifference: number }
  /** A restore has to be reviewed, or is paused. */
  | { kind: 'recovery'; state: 'review' | 'paused' }
  /**
   * The public server says that Home was restored, and Home knows nothing of it. The link waits. "Yes" is route 48, "No"
   * leads to route 41 with `exposed`. It ends by itself if the public server says something else later.
   */
  | { kind: 'unexpected-restore' };

export type Link =
  /** Home only. */
  | { state: 'none' }
  | {
    state: 'up' | 'down';
    /**
     * Where Home connects: an IP address, or a name that leads only to the public server. It is never the public name.
     * `null`: Home has none yet, and `problem` says so. Route 49 changes it.
     */
    address: string | null;
    port: number;
    /** At the last try nobody answered there. */
    unanswered: boolean;
    /** Since when it is up or down. */
    since: Timestamp;
    /** Home is at the public server just now, or on the way there. */
    checking: boolean;
    /** When it checks in again, if nothing happens before. `null` while it does, and when it has stopped. */
    nextCheck: Timestamp | null;
    /**
     * When Home last checked in and both had everything, also while the link is down. `null`: not since Home started. It
     * does not remember whether it did before.
     */
    lastSync: Timestamp | null;
    /** As far as Home knows, nothing waits in either direction. */
    inSync: boolean;
    problem: LinkProblem | null;
    /** `down`, although the public server answers: the link stands still until something has happened at Home. */
    waits: LinkWaits | null;
    /** The public server's clock minus Home's, in milliseconds. `null` when it was never read. */
    clockDifference: number | null;
    /** The last 30 minutes, oldest first; the last one is the present minute. */
    minutes: Minute[];
  };

/**
 * `up`: from one good check-in to the next. `down`: out of reach for at least a part of the minute. `unknown`: Home was
 * not running, not paired, had not been there yet, or the link stood still although the public
 * server answered.
 */
export type Minute = 'up' | 'down' | 'unknown';

export type LinkWaits =
  /** To the question of `unexpected-restore`. */
  | 'answer'
  /** What to do with collections that cannot be opened: `recovery` with the state `paused`. */
  | 'decision'
  /** On the disk of Home. */
  | 'space';

export type LinkProblem =
  /** The public server has no space for new changes. Nothing that waits is lost. */
  | 'storage-full'
  /** The programs do not fit together: one has to be updated. */
  | 'version'
  /** The public server does not accept this Home any more: pair again. */
  | 'refused'
  /** Home does not know where the public server is: route 49 tells it. */
  | 'no-address'
  /** Another server answers at the address. Home sends it nothing and tries again. */
  | 'wrong-server'
  /** An answer that makes no sense. Home has stopped the link. */
  | 'failed'
  /** The public server says that Home removed what it never removed. Home ignored it, and the link goes on. */
  | 'false-marks';

export type Server = {
  now: Timestamp;
  publicName: string | null;
  link: Link;
  certificate: Certificate;
};

export type Certificate =
  /** Neither a public server nor certificate files. */
  | { state: 'none' }
  | { state: 'waiting' }
  | {
    state: 'ready';
    validUntil: Timestamp;
    /** From the public server, or from files on the home machine. */
    source: 'server' | 'files';
  }
  | {
    state: 'failed';
    /** `files`: the certificate files have expired. */
    source: 'server' | 'files';
    /**
     * What the certificate service said, if anything. Or why Home does not take what the public server has: it cannot be
     * used (`unusable`), or no authority that the system knows has signed it, and Home has a better one (`untrusted`).
     */
    reason: string | null;
    /** Until when an older certificate still works. `null`: there is none, or it has ended. */
    validUntil: Timestamp | null;
  };

/**
 * `code`: the whole text that the public server printed. `address`: where it is, as in `Link`. The code has only the public
 * name, and that one leads to Home in the home network.
 */
export type PairServer = { code: string; address: string };

/** The same public server has another address now. The pairing stays, and its key says whether it is the right server. */
export type ServerAddress = { address: string };

/**
 * `exposed`: somebody may have had access to the public server. Home then has its certificate revoked at once and gives
 * every collection a new key, and goes on with that until it has worked. The passwords of the devices stay: each device
 * has to be removed and added again.
 */
export type RemoveServer = { exposed: boolean };

// Conflicts and history

export type ItemKind = 'event' | 'task' | 'note' | 'contact';

/** `id` is good for a URL and means nothing else. */
export type ItemRef = {
  id: string;
  kind: ItemKind;
  /** Of the version shown now, or of the last one before it was deleted. `null` when it has none. */
  title: string | null;
  /** The first day of an event, or the due day of a task. */
  date: LocalDate | null;
  collection: ItemCollection;
  /** The latest version. */
  changedAt: Timestamp;
};

/** `removed`: its history can be read, but nothing can be restored into it. */
export type ItemCollection = CollectionRef & { removed: boolean };

export type Conflicts = {
  /** Items with competing versions. An item can be in both lists. */
  conflicts: ConflictItem[];
  /** One for each edit, the latest first. */
  refused: RefusedEdit[];
  unreadable: UnreadableEdit[];
  /** The first page of route 34. */
  recent: HistoryPage;
};

export type ConflictItem = ItemRef & {
  /** How many versions compete with the one that is shown, at least 1. */
  competing: number;
} & Deletion; // the earliest of these. Only when all of them wait, it has no day either

/**
 * When a competing version is deleted. It has no day while something else has to happen first: the public server must
 * have it (`server`), or another version with its name must be gone, which would appear in the apps instead
 * (`other-version`).
 */
export type Deletion =
  | { deletedAt: Timestamp; waitsFor: null }
  | { deletedAt: null; waitsFor: 'server' | 'other-version' };

/** What a list says about an edit that was not applied. The whole of it is among the versions of its item. */
export type RefusedEdit = {
  item: ItemRef;
  version: string;
  /** The start that the edit wanted, or the due time of a task. `null` for a contact. */
  time: LocalTime | null;
  refusedAt: Timestamp;
  deletedAt: Timestamp;
  /** As in `Version`. */
  person: PersonRef | null;
  device: { id: Id; name: string } | null;
};

/**
 * Items with a version that is not `shown`, the latest change first, also when nothing is shown any more. A version that
 * was deleted as a conflict is not there.
 */
export type HistoryPage = { items: ItemRef[]; next: string | null };

/**
 * An edit from the public server that Home could not open or check, and has set aside. `checked` ends the notice, and
 * the edit is no longer listed. Home still keeps it until the usual clean-up.
 */
export type UnreadableEdit = {
  id: string;
  /** `null` when Home does not know the collection. */
  collection: CollectionRef | null;
  receivedAt: Timestamp;
};

/** For the comparison and for the history. */
export type ItemView = ItemRef & {
  /** First the one that is `shown`, if any, then `competing`, `refused` and `replaced`, each with the latest first. */
  versions: Version[];
  /** Two of the versions that are not `replaced` also differ in something that `content` does not have. */
  otherDifferences: boolean;
  /** As in `Link`. Only useful when versions of both servers compete. */
  clockDifference: number | null;
};

export type Version =
  & {
    id: string;
    recordedBy: 'home' | 'away';
    /** For a refused edit: when it was refused. */
    recordedAt: Timestamp;
  }
  & (
    /** What apps have now, or history. `content` is `null` for a deletion. */
    | { state: 'shown' | 'replaced'; content: ItemContent | null }
    /** Another edit that nobody has decided about, also one that was filed under another name. */
    | { state: 'competing'; content: ItemContent } & Deletion
    /**
     * An edit that was refused, because it was made on an old copy (412). It never was a version for apps, and does
     * not compete with one. It ends when its content is restored, when someone saves the same again, or with route 47.
     */
    | {
      state: 'refused';
      content: ItemContent;
      deletedAt: Timestamp;
      /** `null` when they were removed since. */
      person: PersonRef | null;
      /** `null` when it is not known, or was removed since. */
      device: { id: Id; name: string } | null;
    }
  );

// `deletedAt` is when Home learned of the version plus the days in `Settings`. The next clean-up after that deletes it
// for good, on both servers: it is then in no list and in no history. What it had replaced is ordinary history.

export type ItemContent = {
  title: string | null;
  /** Events: start and end. The end of an event of whole days is its last day. Tasks: `end` is the due time. */
  start: LocalTime | null;
  end: LocalTime | null;
  place: string | null;
  /** Everything else that is worth comparing, only what is there. A name can come more than once. */
  details: { name: DetailName; value: string }[];
};

/** `YYYY-MM-DD` */
export type LocalDate = string;

/** As written in the event, not converted. */
export type LocalTime = {
  date: LocalDate;
  /** `HH:MM`. `null` for whole days. */
  time: string | null;
  /** Such as `Europe/Oslo` or `UTC`. `null` when the event has none and follows the clock on the wall. */
  zone: string | null;
};

export type DetailName =
  | 'notes'
  | 'repeats'
  | 'changed-dates'
  | 'reminder'
  | 'guests'
  | 'status'
  | 'link'
  | 'email'
  | 'phone'
  | 'address'
  | 'birthday'
  | 'organization';

/**
 * Saves `version`, which must have `content`, as a new whole version for everyone, also to keep the one that is shown. It replaces all competing
 * ones. Refused edits with other content stay as they are. `seen` has the IDs of all versions that were `shown` or
 * `competing`: if that is no longer so, `changed`.
 */
export type RestoreVersion = { version: string; seen: string[] };

// Settings

export type Settings = {
  /**
   * After how many days a competing version or a refused edit is deleted: a whole number, at least 1. A change counts at
   * once, also for those that are there already. The ordinary history does not follow it.
   */
  conflictDays: number;
};

export const DEFAULT_CONFLICT_DAYS = 180;

// After a restore

export type Recovery =
  | { state: 'none' }
  /** Collections that cannot be opened. Nothing of the public server is used until the admin accepts the loss. */
  | (Restored & { state: 'paused'; unrecoverable: LostCollection[] })
  | (Restored & {
    state: 'review';
    /** Changes from the public server have not all come back yet, so `differences` is not complete. */
    waiting: boolean;
    devices: DeviceView[];
    /**
     * Devices that only the public server knew. They were added after the backup, Home cannot tell their names, and
     * they were removed.
     */
    lostDevices: number;
    differences: AccessDifference[];
  });

export type Restored = {
  /** `null` when Home only noticed that it was put back, but not by which backup. */
  backupAt: Timestamp | null;
  /** Over 180 days old: items deleted since then can come back. */
  old: boolean;
  /** `false`: the backup has no public server. If there was one, it has to be paired again. */
  paired: boolean;
};

/** Home may only know that it exists. */
export type LostCollection = {
  id: Id;
  name: string | null;
  contents: Contents[] | null;
};

/** The two servers disagreed about one device and one collection. Granting again is route 31, for the person. */
export type AccessDifference = {
  device: { id: Id; name: string; kind: DeviceKind };
  person: PersonRef;
  collection: CollectionRef;
  backup: Access | null;
  away: Access | null;
  /** What Home decided, or what the admin has granted since. `null`: no access. */
  now: Access | null;
};

/** Exactly the collections that were listed. */
export type AcceptLoss = { collections: Id[] };

// The same table for the compiler

/** `request` is the body. Parts of the path that begin with `:` are IDs. */
export type Routes = {
  'GET /session': { request: null; answer: SessionState };
  'POST /session': { request: SignIn; answer: SignedIn };
  'DELETE /session': { request: null; answer: null };
  'POST /setup/code': { request: SetupCode; answer: null };
  'POST /setup': { request: Setup; answer: SignedIn };
  'GET /my/devices': { request: null; answer: MyDevice[] };
  'GET /my/devices/:device': { request: null; answer: MyDevicePage };
  'POST /my/devices/:device/setup': { request: null; answer: DeviceSetup };
  'POST /my/devices/:device/profile': {
    request: RenewProfile;
    answer: Profile;
  };
  'DELETE /my/devices/:device/profile': { request: null; answer: null };
  'GET /my/collections': { request: null; answer: AccessRow[] };
  'PUT /my/password': { request: NewPassword; answer: null };
  'GET /my/sessions': { request: null; answer: Browser[] };
  'DELETE /my/sessions/:browser': { request: null; answer: Browser[] };
  'GET /overview': { request: null; answer: Overview };
  'GET /people': { request: null; answer: Person[] };
  'POST /people': { request: NewPerson; answer: PersonView };
  'GET /people/:person': { request: null; answer: PersonView };
  'PATCH /people/:person': { request: PersonChange; answer: PersonView };
  'DELETE /people/:person': { request: RemovePerson; answer: null };
  'GET /devices': { request: null; answer: DeviceList };
  'POST /devices': { request: NewDevice; answer: DeviceSetup };
  'GET /devices/:device': { request: null; answer: DevicePage };
  'PATCH /devices/:device': { request: DeviceChange; answer: DevicePage };
  'DELETE /devices/:device': { request: null; answer: DeviceList };
  /**
   * A new password for a device that Home has never seen. The old one ends: at Home at once, at the public server with
   * the next exchange. The device keeps its name and has another ID afterwards. The one from before still leads to it on
   * routes 7, 20, 21 and 22. Here it is `changed`: whoever asks does not know of the password that came after it.
   */
  'POST /devices/:device/setup': { request: null; answer: DeviceSetup };
  'POST /devices/:device/profile': { request: RenewProfile; answer: Profile };
  'DELETE /devices/:device/profile': { request: null; answer: null };
  'GET /collections': { request: null; answer: Collection[] };
  'POST /collections': { request: NewCollection; answer: CollectionView };
  'GET /collections/:id': { request: null; answer: CollectionView };
  'PATCH /collections/:id': {
    request: CollectionChange;
    answer: CollectionView;
  };
  'DELETE /collections/:id': { request: null; answer: null };
  'POST /collections/:id/key': { request: null; answer: CollectionView };
  'PUT /collections/:id/shares/:person': {
    request: ShareChange;
    answer: CollectionView;
  };
  'DELETE /collections/:id/shares/:person': {
    request: null;
    answer: CollectionView;
  };
  'GET /conflicts': { request: null; answer: Conflicts };
  'GET /history': { request: null; answer: HistoryPage };
  'GET /items/:item': { request: null; answer: ItemView };
  'POST /items/:item/restore': { request: RestoreVersion; answer: ItemView };
  /** Deletes one refused edit now and for good. The item itself does not change. */
  'DELETE /items/:item/refused/:version': { request: null; answer: null };
  'GET /unreadable/:edit': { request: null; answer: UnreadableEdit };
  'POST /unreadable/:edit/checked': { request: null; answer: null };
  'GET /server': { request: null; answer: Server };
  'POST /server': { request: PairServer; answer: Server };
  'PUT /server/address': { request: ServerAddress; answer: Server };
  /** Home checks in now. Answers when it has been there, or could not get there, or after 20 seconds. */
  'POST /server/check': { request: null; answer: Server };
  'DELETE /server': { request: RemoveServer; answer: Server };
  'GET /recovery': { request: null; answer: Recovery };
  'POST /recovery/accept-loss': { request: AcceptLoss; answer: Recovery };
  'POST /recovery/confirm': { request: null; answer: Recovery };
  'POST /recovery/finish': { request: null; answer: Recovery };
  'GET /settings': { request: null; answer: Settings };
  'PUT /settings': { request: Settings; answer: Settings };
};
