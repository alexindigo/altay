// Configuration profiles for iPhone and Mac: both accounts in one file. It has the password in it, so it is kept in
// memory only, and only for minutes.
import type { Id } from '#altay/contract/ids.ts';
import type { Bytes } from '#altay/net/der.ts';
import { cleanCode, newCode } from './handover-code.ts';
import type { Profile, ProfileState, Timestamp } from './types.ts';

/** Where apps find Altay. */
export type Address = { name: string; port: number };

export type Account = {
  device: Id;
  deviceName: string;
  username: string;
  password: string;
  address: Address;
};

type Value = string | number | boolean | Value[] | { [key: string]: Value };

export function escapeXml(text: string): string {
  // XML has no way to write these.
  return text.replace(/\p{Cc}|\ufffe|\uffff/gu, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function writeValue(value: Value, indent = ''): string {
  if (typeof value === 'string') {
    return `${indent}<string>${escapeXml(value)}</string>`;
  }
  if (typeof value === 'number') return `${indent}<integer>${value}</integer>`;
  if (typeof value === 'boolean') return `${indent}<${value}/>`;
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    const items = value.map((one) => writeValue(one, inner));
    return [`${indent}<array>`, ...items, `${indent}</array>`].join('\n');
  }
  const fields = Object.entries(value).flatMap(([key, one]) => [
    `${inner}<key>${escapeXml(key)}</key>`,
    writeValue(one, inner),
  ]);
  return [`${indent}<dict>`, ...fields, `${indent}</dict>`].join('\n');
}

/** Apple's types `com.apple.caldav.account` and `com.apple.carddav.account`. The apps find the rest themselves. */
export function writeProfile(account: Account): string {
  const { device, deviceName, username, password, address } = account;
  const identifier = `altay.${device}`;
  const payload = (
    type: 'caldav' | 'carddav',
    prefix: 'CalDAV' | 'CardDAV',
    title: string,
  ) => ({
    PayloadType: `com.apple.${type}.account`,
    PayloadVersion: 1,
    PayloadIdentifier: `${identifier}.${type}`,
    PayloadUUID: crypto.randomUUID(),
    PayloadDisplayName: title,
    [`${prefix}AccountDescription`]: `Altay ${title}`,
    [`${prefix}HostName`]: address.name,
    [`${prefix}Port`]: address.port,
    [`${prefix}UseSSL`]: true,
    [`${prefix}Username`]: username,
    [`${prefix}Password`]: password,
  });
  const profile = {
    PayloadType: 'Configuration',
    PayloadVersion: 1,
    PayloadIdentifier: identifier,
    PayloadUUID: crypto.randomUUID(),
    PayloadDisplayName: `Altay for ${deviceName}`,
    PayloadDescription: 'Calendars and contacts from your Altay at home.',
    PayloadContent: [
      payload('caldav', 'CalDAV', 'Calendars'),
      payload('carddav', 'CardDAV', 'Contacts'),
    ],
  };
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    writeValue(profile),
    '</plist>',
    '',
  ].join('\n');
}

export const PROFILE_MS = 15 * 60_000;
/** After the first request. Safari may ask twice. */
export const AGAIN_MS = 5 * 60_000;
/** How long Home remembers what became of a profile. After that it says nothing any more about what to do next. */
export const REMEMBER_MS = 60 * 60_000;

/** As text, or signed. */
export type ProfileFile = string | Bytes;

export type SignedProfile = { file: Bytes } & Pick<Profile, 'verifiedUntil'>;

type Waiting = {
  file: ProfileFile;
  device: Id;
  until: Timestamp;
  /** Asked for already. */
  isTaken?: boolean;
  timer: ReturnType<typeof setTimeout>;
};

/** Profiles that wait for the phone. The code is all that somebody needs to get one. */
export class Profiles {
  readonly #clock: () => number;
  readonly #waiting = new Map<string, Waiting>();
  /** By device, also after the end of the address. */
  readonly #states = new Map<Id, ProfileState>();

  constructor(clock: () => number) {
    this.#clock = clock;
  }

  /** One for each device: the code before this one ends. */
  add(device: Id, file: ProfileFile): { code: string; until: Timestamp } {
    this.#dropOld();
    this.dropDevice(device);
    const code = newCode();
    const until = this.#clock() + PROFILE_MS;
    this.#states.set(device, { loaded: null, until });
    this.#keep(code, { file, device, until });
    return { code, until };
  }

  /**
   * Again only within minutes, and never longer than without the first request. `typed`: a code in any spelling that
   * `cleanCode` knows.
   */
  take(typed: string): ProfileFile | null {
    this.#dropOld();
    const code = cleanCode(typed);
    const found = code === null ? undefined : this.#waiting.get(code);
    if (code === null || found === undefined) return null;
    const { file, device, isTaken } = found;
    if (!isTaken) {
      const now = this.#clock();
      const until = Math.min(found.until, now + AGAIN_MS);
      this.#states.set(device, { loaded: now, until });
      this.#drop(code);
      this.#keep(code, { file, device, until, isTaken: true });
    }
    return file;
  }

  #keep(code: string, one: Omit<Waiting, 'timer'>): void {
    // Also when nobody asks for anything any more.
    const wait = one.until - this.#clock();
    const timer = setTimeout(() => this.#drop(code), wait);
    Deno.unrefTimer(timer);
    this.#waiting.set(code, { ...one, timer });
  }

  #drop(code: string): void {
    clearTimeout(this.#waiting.get(code)?.timer);
    this.#waiting.delete(code);
  }

  /** For the pages of the device. `null`: it had none, or that was long ago, or before Home started. */
  stateOf(device: Id): ProfileState | null {
    this.#dropOld();
    return this.#states.get(device) ?? null;
  }

  /** Nobody needs the address any more. */
  end(device: Id): void {
    this.#dropWhere((one) => one.device === device);
    const state = this.#states.get(device);
    if (state === undefined) return;
    const until = Math.min(state.until, this.#clock());
    this.#states.set(device, { ...state, until });
  }

  /** The device is gone, and the password in the profile is worth nothing. */
  dropDevice(device: Id): void {
    this.#dropWhere((one) => one.device === device);
    this.#states.delete(device);
  }

  clear(): void {
    this.#dropWhere(() => true);
    this.#states.clear();
  }

  #dropOld(): void {
    const now = this.#clock();
    this.#dropWhere(({ until }) => until <= now);
    for (const [device, { until }] of this.#states) {
      if (until + REMEMBER_MS <= now) this.#states.delete(device);
    }
  }

  #dropWhere(isGone: (waiting: Waiting) => boolean): void {
    for (const [code, waiting] of this.#waiting) {
      if (isGone(waiting)) this.#drop(code);
    }
  }
}
