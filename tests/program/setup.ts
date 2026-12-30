// A whole Home in a temporary folder, on free ports, and apps that trust only its certificate.
import type { Authority } from '#altay/program/authority.ts';
import { startHome } from '#altay/program/home.ts';
import { createLog } from '#altay/program/log.ts';
import { readSettings } from '#altay/program/settings.ts';
import { openStore } from '#altay/program/store.ts';
import { createAuthority } from '../net/acme/fake-ca.ts';
import type { Store } from '#altay/store/store.ts';
import { HOME_AT, HomeDns, NAME } from './network.ts';
import { addFirstPerson, type FirstPerson } from './first-person.ts';
import type { Login } from './people.ts';

export { NAME };

export const authority = await createAuthority();
export const pair = await authority.server({ dns: NAME, ip: [127, 0, 0, 1] });

export const defaults = await Deno.readTextFile(
  new URL('../../defaults/altay.toml', import.meta.url),
);

export type Call = {
  headers?: Record<string, string>;
  body?: string;
  /** Otherwise the first person. `null` sends no login. */
  person?: Login | null;
};

export type Home = {
  ports: { https: number; http: number };
  log: string[];
  /** One request over HTTPS, as the first person. */
  send(method: string, path: string, call?: Call): Promise<Response>;
};

const NOWHERE = 'https://127.0.0.1:1/directory';

/** A folder with everything that Home needs, before its first start. */
export class HomeFolder implements AsyncDisposable {
  readonly dir = Deno.makeTempDirSync();
  readonly data = `${this.dir}/data`;
  readonly environment: Record<string, string>;
  person: FirstPerson | null = null;
  readonly dns = new HomeDns();
  /** Nobody is there. A test that needs an authority starts one on this machine: the real one is never asked. */
  authority: Authority = {
    directories: { production: NOWHERE, staging: NOWHERE },
  };

  constructor() {
    const certificate = `${this.dir}/chain.pem`;
    const key = `${this.dir}/key.pem`;
    Deno.writeTextFileSync(certificate, pair.cert);
    Deno.writeTextFileSync(key, pair.key);
    this.environment = {
      ALTAY_DATA: this.data,
      ALTAY_NAME: NAME,
      ALTAY_HTTPS_BIND: HOME_AT,
      ALTAY_HTTPS_PORT: '0',
      ALTAY_HTTPS_CERTIFICATE: certificate,
      ALTAY_HTTPS_KEY: key,
      ALTAY_HTTP_BIND: HOME_AT,
      ALTAY_HTTP_PORT: '0',
      ALTAY_LOG_LEVEL: 'debug',
    };
  }

  /** Changes the store while Home is not running. */
  async prepare<T>(work: (store: Store) => Promise<T>): Promise<T> {
    await using parts = new AsyncDisposableStack();
    return await work(openStore({ data: this.data, role: 'home' }, parts));
  }

  async addPerson(username = 'anna'): Promise<FirstPerson> {
    return this.person = await this.prepare((store) =>
      addFirstPerson(store, username)
    );
  }

  /** From the start to the stop of the program. */
  async run(work: (home: Home) => Promise<void>): Promise<string[]> {
    const lines: string[] = [];
    const settings = readSettings({
      defaults,
      file: null,
      environment: this.environment,
    });
    const log = createLog(settings.log.level, (line) => lines.push(line));
    await using running = await startHome(settings, log, {
      ...this.authority,
      lookup: this.dns.lookup,
    });
    using client = Deno.createHttpClient({ caCerts: [authority.root] });
    const { ports } = running;
    await work({
      ports,
      log: lines,
      send: (method, path, { headers, body, person = this.person } = {}) =>
        fetch(`https://127.0.0.1:${ports.https}${path}`, {
          method,
          body,
          client,
          redirect: 'manual',
          headers: { ...loginOf(person), ...headers },
        }),
    });
    return lines;
  }

  [Symbol.asyncDispose](): Promise<void> {
    return Deno.remove(this.dir, { recursive: true });
  }
}

export function loginOf(person: Login | null): Record<string, string> {
  if (person === null) return {};
  const login = btoa(`${person.username}:${person.password}`);
  return { authorization: `Basic ${login}` };
}

export function event(uid: string, title: string): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Example//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20260101T120000Z',
    'DTSTART:20260105T090000Z',
    'DTEND:20260105T100000Z',
    `SUMMARY:${title}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

export const ICS = { 'content-type': 'text/calendar; charset=utf-8' };
