// Everything behind the web API that is not a rule of the store: signing in, the first setup, passwords and
// profiles.
import type { Id } from '#altay/contract/ids.ts';
import { newId } from '#altay/crypto/ids.ts';
import { formatPassword } from '#altay/crypto/password.ts';
import {
  addDevice,
  deviceIn,
  removeDevice,
} from '#altay/store/admin/devices.ts';
import {
  hasAdmin,
  personById,
  personByUsername,
  type PersonRow,
  refOf,
} from '#altay/store/admin/household.ts';
import {
  addFirstAdmin,
  addMember,
  changePerson,
  removePerson,
} from '#altay/store/admin/people.ts';
import {
  beginSession,
  endSession,
  sessionByHash,
  type SessionRow,
  useSession,
} from '#altay/store/admin/sessions.ts';
import { StorageFullError, type Store } from '#altay/store/store.ts';
import { browserName, hashSecret, newSecret } from './browser.ts';
import { BusyError, Passwords } from './passwords.ts';
import type { Exchange, PublicServer } from './ports.ts';
import { type Address, Profiles, writeProfile } from './profile.ts';
import { invalid, Refusal } from './refusal.ts';
import { isSetupCode, newSetupCode } from './setup-code.ts';
import { Tries } from './tries.ts';
import type {
  DeviceSetup,
  NewDevice,
  NewPassword,
  NewPerson,
  PersonChange,
  PersonView,
  RemovePerson,
  Setup,
  SignedIn,
  SignIn,
} from './types.ts';
import {
  cleanColor,
  cleanName,
  cleanPassword,
  cleanUsername,
  foldUsername,
} from './values.ts';
import { isReady } from './overview.ts';

export type AdministrationOptions = {
  store: Store;
  server: PublicServer;
  exchange: Exchange;
  /** The public name and the port of HTTPS. `null` when no name is set. */
  address: Address | null;
  /** Of the running program. */
  version: string;
  /** Only tests use fewer. */
  rounds?: number;
};

/** Who asks. `session` is the ID, which is no secret. */
export type Visitor = { person: PersonRow; session: Id };

/** Sent to the browser once, as a cookie. */
export type Entrance = { secret: string; signedIn: SignedIn };

/** What a browser says about itself, and the secret that it had until now. */
export type Client = { userAgent: string | null; secret: string | null };

/** How exact the last use of a browser is. */
const USED_STEP_MS = 60_000;
/** Someone who has to wait for others, not for a pause. */
const BUSY_MS = 10_000;
const SETUP = 'setup';

export class Administration {
  readonly store: Store;
  readonly server: PublicServer;
  readonly exchange: Exchange;
  readonly address: Address | null;
  readonly profiles: Profiles;
  readonly #version: string;
  readonly #passwords: Passwords;
  readonly #signIns: Tries;
  readonly #others: Tries;
  #setupCode: string | null = null;

  private constructor(options: AdministrationOptions) {
    const { store, server, exchange, address, version, rounds } = options;
    this.store = store;
    this.server = server;
    this.exchange = exchange;
    this.address = address;
    this.profiles = new Profiles(store.clock);
    this.#version = version;
    this.#passwords = new Passwords(rounds);
    this.#signIns = new Tries(store.clock);
    this.#others = new Tries(store.clock);
  }

  static async open(options: AdministrationOptions): Promise<Administration> {
    if (options.store.role !== 'home') {
      throw new Error('only Home has an administration');
    }
    const home = new Administration(options);
    if (!await home.isSetUp()) home.#setupCode = newSetupCode();
    return home;
  }

  /** For the log of the program, and nowhere else. `null` when there is an admin. A restart makes a new one. */
  get setupCode(): string | null {
    return this.#setupCode;
  }

  close(): void {
    this.profiles.clear();
  }

  get now(): number {
    return this.store.clock();
  }

  isSetUp(): Promise<boolean> {
    return this.store.read((db) => Promise.resolve(hasAdmin(db)));
  }

  // First setup

  async checkSetupCode(typed: string): Promise<void> {
    const code = this.#setupCode;
    if (code === null || await this.isSetUp()) throw new Refusal('setup_done');
    this.#requireNoPause(this.#others, SETUP);
    if (!await isSetupCode(typed, code)) {
      throw new Refusal('bad_code', { field: 'code' });
    }
    this.#others.forget(SETUP);
  }

  /** The code is used up only when the household exists. */
  async setUp(
    { code, person, calendar }: Setup,
    client: Client,
  ): Promise<Entrance> {
    await this.checkSetupCode(code);
    const account = {
      name: cleanName(person.name),
      username: cleanUsername(person.username),
      password: cleanPassword(person.password, 'password'),
    };
    const first = {
      name: cleanName(calendar.name),
      color: cleanColor(calendar.color),
    };
    const password = await this.#hash(account.password);
    const id = await addFirstAdmin(
      this.store,
      { ...account, password },
      first,
    );
    this.#setupCode = null;
    return await this.#enter(id, password, client);
  }

  // Signing in

  async signIn(
    { username, password }: SignIn,
    client: Client,
  ): Promise<Entrance> {
    if (!await this.isSetUp()) throw new Refusal('setup_needed');
    const name = nameToTry(username);
    this.#requireNoPause(this.#signIns, name);
    const person = await this.store.read((db) =>
      Promise.resolve(personByUsername(db, name))
    );
    const stored = person?.password ?? null;
    const isRight = await this.#verify(password, stored);
    if (!isRight || person === undefined) throw new Refusal('bad_login');
    this.#signIns.forget(name);
    return await this.#enter(person.id, stored!, client);
  }

  async #enter(
    id: Id,
    password: string,
    { userAgent, secret: old }: Client,
  ): Promise<Entrance> {
    const secret = newSecret();
    const session = {
      id: newId(),
      hash: await hashSecret(secret),
      person: id,
      browser: browserName(userAgent),
    };
    const oldHash = old === null ? null : await hashSecret(old);
    if (!await beginSession(this.store, session, password, oldHash)) {
      throw new Refusal('bad_login');
    }
    const person = await this.store.read((db) =>
      Promise.resolve(personById(db, id))
    );
    if (person === undefined) throw new Refusal('bad_login');
    return { secret, signedIn: this.signedIn(person) };
  }

  signedIn(person: PersonRow): SignedIn {
    return {
      state: 'signed-in',
      person: { ...refOf(person), role: person.role },
      version: this.#version,
    };
  }

  /** Who has this secret. `null` also when the session has ended meanwhile. */
  async visitor(secret: string | null): Promise<Visitor | null> {
    if (secret === null) return null;
    const hash = await hashSecret(secret);
    const found = await this.store.read((db) => {
      const session = sessionByHash(db, hash);
      const person = session && personById(db, session.person);
      return Promise.resolve(person && { person, session });
    });
    if (found === undefined) return null;
    await this.#noteUse(found.session);
    return { person: found.person, session: found.session.id };
  }

  /** The time is only for people to read, so a full disk is no reason to fail. */
  async #noteUse({ id, used }: SessionRow): Promise<void> {
    if (Math.abs(this.now - used) < USED_STEP_MS) return;
    try {
      await useSession(this.store, id);
    } catch (error) {
      if (!(error instanceof StorageFullError)) throw error;
    }
  }

  async signOut({ person, session }: Visitor): Promise<void> {
    await endSession(this.store, person.id, session);
  }

  // Passwords and people

  /** Their other browsers are signed out. */
  async changeOwnPassword(
    { person, session }: Visitor,
    { current, next }: NewPassword,
  ): Promise<void> {
    const clean = cleanPassword(next, 'next');
    this.#requireNoPause(this.#others, person.id);
    if (!await this.#verify(current, person.password)) {
      throw new Refusal('bad_password', { field: 'current' });
    }
    this.#others.forget(person.id);
    const password = await this.#hash(clean);
    const proof = { password: person.password, session };
    await changePerson(this.store, person.id, { password }, proof);
  }

  async addPerson({ name, username, password }: NewPerson): Promise<Id> {
    const account = {
      name: cleanName(name),
      username: cleanUsername(username),
      password: password === null ? null : cleanPassword(password, 'password'),
    };
    return await addMember(this.store, {
      ...account,
      password: account.password === null
        ? null
        : await this.#hash(account.password),
    });
  }

  /** The admin's own password needs the present one, with `changeOwnPassword`. */
  async changePerson(
    { person }: Visitor,
    id: Id,
    { name, password }: PersonChange,
  ): Promise<void> {
    if (password !== undefined && id === person.id) throw invalid('password');
    const change = {
      ...(name === undefined ? {} : { name: cleanName(name) }),
      ...(password === undefined ? {} : {
        password: await this.#hash(cleanPassword(password, 'password')),
      }),
    };
    await changePerson(this.store, id, change);
    if (password === undefined) return;
    const { username } =
      (await this.store.read((db) => Promise.resolve(personById(db, id)))) ??
        {};
    // Someone who forgot it has tried too often already.
    if (username !== undefined) this.#signIns.forget(foldUsername(username));
  }

  async removePerson(id: PersonView['id'], how: RemovePerson): Promise<void> {
    const devices = await removePerson(this.store, id, how);
    for (const device of devices) this.profiles.dropDevice(device);
  }

  async #hash(password: string): Promise<string> {
    return await this.#passwords.hash(password).catch(this.#busy);
  }

  async #verify(password: string, stored: string | null): Promise<boolean> {
    // Never too long to hash, and never an error that tells what was sent.
    let clean: string;
    try {
      clean = cleanPassword(password, 'password');
    } catch {
      clean = ' ';
      stored = null;
    }
    return await this.#passwords.verify(clean, stored).catch(this.#busy);
  }

  readonly #busy = (error: unknown): never => {
    if (!(error instanceof BusyError)) throw error;
    throw new Refusal('paused', { retryAt: this.now + BUSY_MS });
  };

  #requireNoPause(tries: Tries, name: string): void {
    const retryAt = tries.begin(name);
    if (retryAt !== null) throw new Refusal('paused', { retryAt });
  }

  // Devices

  /** The only time that the password leaves Home. */
  async addDevice({ person, kind, name }: NewDevice): Promise<DeviceSetup> {
    const { address, store } = this;
    if (!isReady(address, this.server.certificate(), this.now)) {
      throw new Refusal('no_certificate');
    }
    const typed = name?.trim() ? cleanName(name) : null;
    const { id, password } = await addDevice(store, {
      person,
      kind,
      name: typed,
    });
    const device = await store.read((db) => Promise.resolve(deviceIn(db, id)));
    const text = formatPassword(password).replaceAll('-', ' ').toUpperCase();
    const isApple = kind === 'iphone' || kind === 'mac';
    const ticket = !isApple ? null : this.profiles.add(
      id,
      writeProfile({
        device: id,
        deviceName: device.name,
        username: device.person.username,
        password: text.replaceAll(' ', '').toLowerCase(),
        address,
      }),
    );
    return {
      device,
      password: text,
      server: serverUrl(address),
      profile: ticket && `/api/v1/profiles/${ticket}`,
    };
  }

  async removeDevice(id: Id): Promise<void> {
    await removeDevice(this.store, id);
    this.profiles.dropDevice(id);
  }
}

export function serverUrl({ name, port }: Address): string {
  return `https://${name}${port === 443 ? '' : `:${port}`}/`;
}

/** The names are counted in memory. Nobody has one that is this long, so all of these are the same. */
export function nameToTry(typed: string): string {
  const name = foldUsername(typed.trim());
  return name.length > 1000 ? '' : name;
}
