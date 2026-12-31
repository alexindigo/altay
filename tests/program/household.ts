// A Home and a Facade that know each other only by what a person carries from one to the other, and a fake
// authority that gives the certificate.
import { Buffer } from 'node:buffer';
import { request as httpsRequest } from 'node:https';
import { connect } from 'node:tls';
import type { CertificateState } from '#altay/net/public-certificate.ts';
import { databaseIn } from '#altay/program/data-folder.ts';
import { startFacade } from '#altay/program/facade.ts';
import type { Running } from '#altay/program/home.ts';
import { createLog } from '#altay/program/log.ts';
import { readSettings } from '#altay/program/settings.ts';
import { openReader } from '#altay/store/database.ts';
import { readLink } from '#altay/store/link/keep.ts';
import type { Person, Server } from '#altay/admin/types.ts';
import { Browser, type Web } from '../admin/web.ts';
import { getOverHttp } from '../net/acme/certificate-fixture.ts';
import { type FakeCa, startFakeCa } from '../net/acme/fake-ca.ts';
import { FACADE_AT, HOME_AT } from './network.ts';
import type { Login } from './people.ts';
import type { Node } from './phones.ts';
import { defaults, type Home, HomeFolder, loginOf, NAME } from './setup.ts';

export const PASSWORD = 'a long web password';

/** Apps use the one name. `at` is where the DNS of their network sends it: to Home, or to the public server. */
export function appsAt(at: string, port: number, roots: string[]): Node {
  return {
    send: (method, path, { headers, body, person = null } = {}) =>
      new Promise((resolve, reject) => {
        const request = httpsRequest({
          host: at,
          port,
          servername: NAME,
          ca: roots,
          method,
          path,
          agent: false,
          headers: {
            host: NAME,
            ...loginOf(person),
            ...headers,
            ...(body === undefined
              ? {}
              : { 'content-length': String(Buffer.byteLength(body)) }),
          },
        }, async (message) => {
          const chunks = await Array.fromAsync(message);
          const status = message.statusCode!;
          const empty = status === 204 || status === 304;
          resolve(
            new Response(empty ? null : Buffer.concat(chunks as Buffer[]), {
              status,
              headers: message.headers as Record<string, string>,
            }),
          );
        });
        request.on('error', reject);
        request.end(body);
      }),
  };
}

export async function until<T>(
  look: () => Promise<T | null | false>,
  what: string,
): Promise<T> {
  for (let i = 0; i < 600; i++) {
    const found = await look();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`waited in vain: ${what}`);
}

/** What is new on one side gets to the other when Home checks in. Looks each time after that. */
export function afterCheckIn<T>(
  browser: Browser,
  look: () => Promise<T | null | false | undefined>,
  what: string,
): Promise<T> {
  return until(async () => {
    await browser.call('POST /server/check');
    return await look() ?? null;
  }, what);
}

/** It checks the name in the public DNS, where it leads to the Facade, at the port that stands for port 80. */
export function startAuthority(
  plainPort: () => number,
  at = () => FACADE_AT,
): Promise<FakeCa> {
  return startFakeCa({
    now: Date.now,
    probe: async (name, path) => {
      const answer = await getOverHttp(plainPort(), name, path, at());
      if (answer.status !== 200) throw new Error('unauthorized');
      return answer.text;
    },
  });
}

/** `linkAt`: where it listens for Home, if not at its one address. */
export function facadeEnvironment(
  data: string,
  linkPort: number,
  { at = FACADE_AT, linkAt = at }: { at?: string; linkAt?: string } = {},
): Record<string, string> {
  return {
    ALTAY_ROLE: 'facade',
    ALTAY_DATA: data,
    ALTAY_NAME: NAME,
    ALTAY_HTTPS_BIND: at,
    ALTAY_HTTPS_PORT: '0',
    ALTAY_HTTP_BIND: at,
    ALTAY_HTTP_PORT: '0',
    ALTAY_LINK_BIND: linkAt,
    ALTAY_LINK_PORT: String(linkPort),
    ALTAY_LOG_LEVEL: 'debug',
  };
}

/** The latest code in the log of a Facade, exactly as the admin copies it. */
export function pairingCodeIn(log: string[]): string {
  const line = log.findLast((one) => one.includes(' pairing '))!;
  return / code=(\S+)$/.exec(line)![1];
}

export class Household implements AsyncDisposable {
  readonly home = new HomeFolder();
  readonly facadeData = `${this.home.dir}/facade`;
  readonly facadeLog: string[] = [];
  /** Its address. A test can move it before the next start. */
  facadeAt = FACADE_AT;
  #facade: Running | null = null;
  #plainPort = 0;
  /** The next start listens there again, because Home remembers the address. */
  #linkPort = 0;
  #ca: FakeCa | null = null;

  constructor() {
    delete this.home.environment.ALTAY_HTTPS_CERTIFICATE;
    delete this.home.environment.ALTAY_HTTPS_KEY;
  }

  async startFacade(): Promise<void> {
    this.#ca ??= await this.#startAuthority();
    const settings = readSettings({
      defaults,
      file: null,
      environment: facadeEnvironment(this.facadeData, this.#linkPort, {
        at: this.facadeAt,
      }),
    });
    const log = createLog('debug', (line) => this.facadeLog.push(line));
    this.#facade = await startFacade(settings, log, this.home.authority);
    this.#plainPort = this.#facade.ports.http;
    this.#linkPort = this.#facade.ports.link!;
  }

  async #startAuthority(): Promise<FakeCa> {
    const ca = await startAuthority(
      () => this.#plainPort,
      () => this.facadeAt,
    );
    const { directory, roots } = ca;
    const directories = { production: directory, staging: directory };
    this.home.authority = { directories, roots };
    return ca;
  }

  get ca(): FakeCa {
    return this.#ca!;
  }

  /** What the Facade has now. `null` while it has no key. */
  facadeKey(): string | null {
    const db = openReader(databaseIn(this.facadeData));
    try {
      return readLink<CertificateState>(db, 'certificate')?.wanted?.key ?? null;
    } finally {
      db.close();
    }
  }

  async stopFacade(): Promise<void> {
    await this.#facade?.[Symbol.asyncDispose]();
    this.#facade = null;
  }

  get facadePorts(): Running['ports'] {
    return this.#facade!.ports;
  }

  /** What a phone away from home talks to. */
  get away(): Node {
    return appsAt(this.facadeAt, this.facadePorts.https, this.#ca!.roots);
  }

  /** What a phone at home talks to. */
  near(home: Home): Node {
    return appsAt(HOME_AT, home.ports.https, this.#ca!.roots);
  }

  pairingCode(): string {
    return pairingCodeIn(this.facadeLog);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.stopFacade();
    await this.#ca?.close();
    await this.home[Symbol.asyncDispose]();
  }
}

/** The pages of Home in the browser of the admin. */
export function browserAt(home: Pick<Home, 'ports'>): Browser {
  const origin = `http://${HOME_AT}:${home.ports.http}`;
  return new Browser({ origin } as Web);
}

export async function setUp(
  home: Pick<Home, 'ports' | 'log'>,
): Promise<Browser> {
  const code = home.log.map((line) => / setup code=(\S+)$/.exec(line)?.[1])
    .find(Boolean)!;
  const browser = browserAt(home);
  await browser.call('POST /setup', {
    body: {
      code,
      person: { name: 'Anna', username: 'anna', password: PASSWORD },
      calendar: { name: 'Family', color: '#2f7d6b' },
    },
  });
  return browser;
}

/** The certificate that a server shows, in the form in which it is revoked. */
export function shownBy(port: number, host = HOME_AT): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host,
      port,
      servername: NAME,
      rejectUnauthorized: false,
    }, () => {
      resolve(
        Buffer.from(socket.getPeerCertificate().raw).toString('base64url'),
      );
      socket.destroy();
    });
    socket.on('error', reject);
  });
}

/** Until apps can use both nodes. */
export async function pair(
  browser: Browser,
  code: string,
  address = FACADE_AT,
): Promise<Server> {
  await browser.call('POST /server', { body: { code, address } });
  return await until(async () => {
    const server = await browser.call('GET /server');
    const { link, certificate } = server;
    const isUp = link.state === 'up' && link.inSync;
    return isUp && certificate.state === 'ready' && server;
  }, 'link and certificate');
}

export async function addDevice(
  browser: Browser,
): Promise<Login & { id: string }> {
  const [person]: Person[] = await browser.call('GET /people');
  const { password, device } = await browser.call('POST /devices', {
    body: { person: person.id, kind: 'davx5' },
  });
  return { username: person.username, password, id: device.id };
}

/** What an app gets with this password. */
export async function statusFor(node: Node, person: Login): Promise<number> {
  const headers = { depth: '0' };
  const answer = await node.send('PROPFIND', '/dav/', { person, headers });
  await answer.body?.cancel();
  return answer.status;
}

export async function calendarOf(node: Node, person: Login): Promise<string> {
  const path = `/dav/calendars/${person.username}/`;
  const found = await node.send('PROPFIND', path, {
    person,
    headers: { depth: '1' },
  });
  const hrefs = [...(await found.text()).matchAll(/<d:href>([^<]+)</g)];
  return hrefs.map(([, href]) => href).find((href) => href !== path)!;
}
