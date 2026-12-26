// Configuration profiles for iPhone and Mac: both accounts in one file. It has the password in it, so it is kept in
// memory only and delivered once.
import type { Id } from '#altay/contract/ids.ts';
import { newSecret } from './browser.ts';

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

type Waiting = {
  text: string;
  device: Id;
  until: number;
  timer: ReturnType<typeof setTimeout>;
};

/** Profiles that wait for their one delivery. */
export class Profiles {
  readonly #clock: () => number;
  readonly #waiting = new Map<string, Waiting>();

  constructor(clock: () => number) {
    this.#clock = clock;
  }

  /** Returns the ticket. */
  add(device: Id, text: string): string {
    this.#dropOld();
    const ticket = newSecret();
    const until = this.#clock() + PROFILE_MS;
    // Also when nobody asks for anything any more.
    const timer = setTimeout(() => this.drop(ticket), PROFILE_MS);
    Deno.unrefTimer(timer);
    this.#waiting.set(ticket, { text, device, until, timer });
    return ticket;
  }

  /** Only once. */
  take(ticket: string): string | null {
    this.#dropOld();
    const found = this.#waiting.get(ticket);
    this.drop(ticket);
    return found?.text ?? null;
  }

  drop(ticket: string): void {
    clearTimeout(this.#waiting.get(ticket)?.timer);
    this.#waiting.delete(ticket);
  }

  /** The password in it is worth nothing any more. */
  dropDevice(device: Id): void {
    this.#dropWhere((one) => one.device === device);
  }

  clear(): void {
    this.#dropWhere(() => true);
  }

  #dropOld(): void {
    const now = this.#clock();
    this.#dropWhere(({ until }) => until <= now);
  }

  #dropWhere(isGone: (waiting: Waiting) => boolean): void {
    for (const [ticket, waiting] of this.#waiting) {
      if (isGone(waiting)) this.drop(ticket);
    }
  }
}
