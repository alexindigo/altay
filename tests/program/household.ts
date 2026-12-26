// A Home and a Facade that know each other only by what a person carries from one to the other, and a fake
// authority that gives the certificate.
import { Buffer } from 'node:buffer';
import { request as httpsRequest } from 'node:https';
import { connect } from 'node:tls';
import {
  decodePairingCode,
  encodePairingCode,
} from '#altay/net/pairing-code.ts';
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
import type { Login } from './people.ts';
import type { Node } from './phones.ts';
import { defaults, type Home, HomeFolder, loginOf, NAME } from './setup.ts';

export const PASSWORD = 'a long web password';

/** Apps use the one name. The DNS of the test sends it to this machine, and the port says to which node. */
export function appsAt(port: number, roots: string[]): Node {
  return {
    send: (method, path, { headers, body, person = null } = {}) =>
      new Promise((resolve, reject) => {
        const request = httpsRequest({
          host: '127.0.0.1',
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

/** It checks the name at the port of this machine where the Facade answers for port 80. */
export function startAuthority(plainPort: () => number): Promise<FakeCa> {
  return startFakeCa({
    now: Date.now,
    probe: async (name, path) => {
      const answer = await getOverHttp(plainPort(), name, path);
      if (answer.status !== 200) throw new Error('unauthorized');
      return answer.text;
    },
  });
}

export function facadeEnvironment(
  data: string,
  linkPort: number,
): Record<string, string> {
  return {
    ALTAY_ROLE: 'facade',
    ALTAY_DATA: data,
    ALTAY_NAME: NAME,
    ALTAY_HTTPS_BIND: '127.0.0.1',
    ALTAY_HTTPS_PORT: '0',
    ALTAY_HTTP_BIND: '127.0.0.1',
    ALTAY_HTTP_PORT: '0',
    ALTAY_LINK_BIND: '127.0.0.1',
    ALTAY_LINK_PORT: String(linkPort),
    ALTAY_LOG_LEVEL: 'debug',
  };
}

/** The latest code in the log of a Facade, with an address that this machine knows. */
export function pairingCodeIn(log: string[], port?: number): string {
  const line = log.findLast((one) => one.includes(' pairing '))!;
  const code = decodePairingCode(/ code=(\S+)$/.exec(line)![1])!;
  const url = new URL(code.url);
  url.hostname = '127.0.0.1';
  if (port !== undefined) url.port = String(port);
  return encodePairingCode({ ...code, url: url.origin });
}

export class Household implements AsyncDisposable {
  readonly home = new HomeFolder();
  readonly facadeData = `${this.home.dir}/facade`;
  readonly facadeLog: string[] = [];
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
      environment: facadeEnvironment(this.facadeData, this.#linkPort),
    });
    const log = createLog('debug', (line) => this.facadeLog.push(line));
    this.#facade = await startFacade(settings, log, this.home.authority);
    this.#plainPort = this.#facade.ports.http;
    this.#linkPort = this.#facade.ports.link!;
  }

  async #startAuthority(): Promise<FakeCa> {
    const ca = await startAuthority(() => this.#plainPort);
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
    return appsAt(this.facadePorts.https, this.#ca!.roots);
  }

  /** What a phone at home talks to. */
  near(home: Home): Node {
    return appsAt(home.ports.https, this.#ca!.roots);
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
  const origin = `http://127.0.0.1:${home.ports.http}`;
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
export function shownBy(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: '127.0.0.1',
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
): Promise<Server> {
  await browser.call('POST /server', { body: { code } });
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

export async function calendarOf(node: Node, person: Login): Promise<string> {
  const path = `/dav/calendars/${person.username}/`;
  const found = await node.send('PROPFIND', path, {
    person,
    headers: { depth: '1' },
  });
  const hrefs = [...(await found.text()).matchAll(/<d:href>([^<]+)</g)];
  return hrefs.map(([, href]) => href).find((href) => href !== path)!;
}
