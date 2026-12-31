// Everything behind the web API that is not a rule of the store: signing in, the first setup, passwords and
// profiles.
import type { Id } from '#altay/contract/ids.ts';
import { NotNowError } from '#altay/contract/vault.ts';
import { newId } from '#altay/crypto/ids.ts';
import {
  addDevice,
  deviceIn,
  deviceOf,
  phraseOf,
  removeDevice,
  replaceDevice,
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
} from '#altay/store/admin/sessions.ts';
import { changeSettings } from '#altay/store/admin/settings.ts';
import type { Store } from '#altay/store/store.ts';
import { browserName, hashSecret, newSecret } from './browser.ts';
import { handoverPath } from './handover.ts';
import { BusyError, Passwords } from './passwords.ts';
import type { Exchange, PublicServer } from './ports.ts';
import {
  type Address,
  Profiles,
  type SignedProfile,
  writeProfile,
} from './profile.ts';
import { invalid, Refusal } from './refusal.ts';
import { isSetupCode, newSetupCode } from './setup-code.ts';
import { Tries } from './tries.ts';
import type {
  Device,
  DeviceSetup,
  ErrorCode,
  FieldName,
  Installation,
  NewDevice,
  NewPassword,
  NewPerson,
  PersonChange,
  PersonView,
  Profile,
  RemovePerson,
  RenewProfile,
  Settings,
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
  /** `null` when it is not known. */
  installation: Installation | null;
  /** Starts the clean-up now. What it deletes depends on the settings. */
  cleanUp: () => void;
  /** Signs a profile. `null`: Home has no certificate for it, and the profile goes out as it is. */
  sign: (profile: string) => SignedProfile | null;
  /** Only tests use fewer. */
  rounds?: number;
};

/** Who asks. `session` is the ID, which is no secret. */
export type Visitor = { person: PersonRow; session: Id };

/** Sent to the browser once, as a cookie. */
export type Entrance = { secret: string; signedIn: SignedIn };

/** What a browser says about itself, and the secret that it had until now. */
export type Client = { userAgent: string | null; secret: string | null };

/** Someone who has to wait for others, not for a pause. */
const BUSY_MS = 10_000;
const SETUP = 'setup';

export class Administration {
  readonly store: Store;
  readonly server: PublicServer;
  readonly exchange: Exchange;
  readonly address: Address | null;
  readonly profiles: Profiles;
  readonly #cleanUp: () => void;
  readonly #sign: AdministrationOptions['sign'];
  readonly #program: Pick<SignedIn, 'version' | 'installation'>;
  readonly #passwords: Passwords;
  readonly #signIns: Tries;
  readonly #others: Tries;
  #setupCode: string | null = null;

  private constructor(options: AdministrationOptions) {
    const { store, server, exchange, address, rounds, cleanUp } = options;
    const { version, installation } = options;
    this.store = store;
    this.server = server;
    this.exchange = exchange;
    this.address = address;
    this.profiles = new Profiles(store.clock);
    this.#program = { version, installation };
    this.#cleanUp = cleanUp;
    this.#sign = options.sign;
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
      throw this.#wrong(this.#others, SETUP, 'bad_code', 'code');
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
    const person = await this.store.read((db) =>
      Promise.resolve(personByUsername(db, name))
    );
    const stored = person?.password ?? null;
    const tried = triesFor(name, stored);
    const isRight = await this.#check(this.#signIns, tried, password, stored);
    if (!isRight || person === undefined) {
      throw this.#wrong(this.#signIns, tried, 'bad_login');
    }
    this.#signIns.forget(tried);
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
      ...this.#program,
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
    const { person, session: { id, used } } = found;
    this.store.lastUse.noteSession(id, used, this.now);
    return { person, session: id };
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
    const { id, password: stored } = person;
    const tried = triesFor(id, stored);
    if (!await this.#check(this.#others, tried, current, stored)) {
      throw this.#wrong(this.#others, tried, 'bad_password', 'current');
    }
    this.#others.forget(tried);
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
  }

  async removePerson(id: PersonView['id'], how: RemovePerson): Promise<void> {
    const devices = await removePerson(this.store, id, how);
    for (const device of devices) this.profiles.dropDevice(device);
  }

  async #hash(password: string): Promise<string> {
    return await this.#passwords.hash(password).catch(this.#busy);
  }

  /** Counts the try. One that would not be checked does not count, or it would cost a stranger nothing. */
  async #check(
    tries: Tries,
    name: string,
    password: string,
    stored: string | null,
  ): Promise<boolean> {
    // Nothing waits between these and the hashing, so what counts is also checked.
    if (tries.pausedUntil(name) === null && this.#passwords.isBusy) {
      throw this.#tooBusy();
    }
    this.#requireNoPause(tries, name);
    return await this.#verify(password, stored);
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
    const isBusy = error instanceof BusyError || error instanceof NotNowError;
    throw isBusy ? this.#tooBusy() : error;
  };

  #tooBusy(): Refusal {
    return new Refusal('paused', { retryAt: this.now + BUSY_MS });
  }

  #requireNoPause(tries: Tries, name: string): void {
    const retryAt = tries.begin(name);
    if (retryAt !== null) throw new Refusal('paused', { retryAt });
  }

  /** The last wrong try before a pause says so at once. */
  #wrong(
    tries: Tries,
    name: string,
    code: ErrorCode,
    field?: FieldName,
  ): Refusal {
    const retryAt = tries.pausedUntil(name);
    return retryAt === null
      ? new Refusal(code, { field })
      : new Refusal('paused', { retryAt });
  }

  /** A shorter time counts at once, also for what is older. */
  async changeSettings(settings: Settings): Promise<void> {
    await changeSettings(this.store, settings);
    this.#cleanUp();
  }

  // Devices

  async addDevice({ person, kind, name }: NewDevice): Promise<DeviceSetup> {
    const address = this.#requireReady();
    const typed = name?.trim() ? cleanName(name) : null;
    const device = { person, kind, name: typed };
    const made = await addDevice(this.store, device).catch(this.#busy);
    return this.#handOut(made, address);
  }

  /** `person`: only if the device is theirs. `null` for the admin. */
  async setUpAgain(id: Id, person: Id | null): Promise<DeviceSetup> {
    const address = this.#requireReady();
    const made = await replaceDevice(this.store, id, person)
      .catch(this.#busy);
    this.profiles.dropDevice(id);
    return this.#handOut(made, address);
  }

  /** Home does not have the password any more, so whoever still has it sends it. */
  async renewProfile(
    id: Id,
    person: Id | null,
    { password }: RenewProfile,
  ): Promise<Profile> {
    const address = this.#requireReady();
    const find = () => this.store.look((db) => deviceOf(db, id, person));
    const phrase = await phraseOf(this.store, find(), password)
      .catch(this.#busy);
    // Again: it can have been removed while its password was checked.
    const device = find();
    if (phrase === null) throw invalid('password');
    const profile = this.#keepProfile(device, phrase, address);
    if (profile === null) throw new Refusal('not_found');
    return profile;
  }

  async endProfile(id: Id, person: Id | null): Promise<void> {
    await this.store.read((db) => Promise.resolve(deviceOf(db, id, person)));
    this.profiles.end(id);
  }

  #requireReady(): Address {
    const { address } = this;
    if (!isReady(address, this.server.certificate(), this.now)) {
      throw new Refusal('no_certificate');
    }
    return address;
  }

  /** The only time that the password leaves Home. */
  #handOut(
    { id, password }: { id: Id; password: string },
    address: Address,
  ): DeviceSetup {
    const device = this.store.look((db) => deviceIn(db, id));
    return {
      device,
      password,
      server: serverUrl(address),
      profile: this.#keepProfile(device, password, address),
    };
  }

  /**
   * `null` for apps that cannot use one. The device must have been read just now, with nothing awaited since: whoever
   * removes it later also drops the profile.
   */
  #keepProfile(
    { id, name, kind, person }: Device,
    password: string,
    address: Address,
  ): Profile | null {
    if (kind !== 'iphone' && kind !== 'mac') return null;
    const text = writeProfile({
      device: id,
      deviceName: name,
      username: person.username,
      password,
      address,
    });
    const signed = this.#sign(text);
    const { code, until } = this.profiles.add(id, signed?.file ?? text);
    return {
      path: handoverPath(code),
      until,
      signed: signed !== null,
      verifiedUntil: signed?.verifiedUntil ?? null,
    };
  }

  async removeDevice(id: Id): Promise<void> {
    this.profiles.dropDevice(await removeDevice(this.store, id));
  }
}

export function serverUrl({ name, port }: Address): string {
  return `https://${name}${port === 443 ? '' : `:${port}`}/`;
}

/**
 * Wrong tries count for one password. Someone who forgot theirs has tried too often already, and must not have to wait
 * with the new one, whoever has set it. `stored`: its hash, which nobody can choose.
 */
function triesFor(name: string, stored: string | null): string {
  return JSON.stringify([name, stored]);
}

export function nameToTry(typed: string): string {
  return foldUsername(typed.trim());
}
