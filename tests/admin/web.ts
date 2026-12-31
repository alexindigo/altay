// The web API on a real port, with a public server that tests move.
import { assertEquals } from '@std/assert';
import type { Reserve } from '#altay/store/reserve.ts';
import type { Id } from '#altay/contract/ids.ts';
import {
  Administration,
  type AdministrationOptions,
} from '#altay/admin/administration.ts';
import { createApi } from '#altay/admin/app.ts';
import { createHandover, isHandoverRequest } from '#altay/admin/handover.ts';
import type { RouteName } from '#altay/admin/handler.ts';
import type {
  Exchange,
  Found,
  LinkStatus,
  PublicServer,
} from '#altay/admin/ports.ts';
import type {
  Certificate,
  ErrorCode,
  Failure,
  Routes,
  SignedIn,
} from '#altay/admin/types.ts';
import type { PairingCode } from '#altay/net/pairing-code.ts';
import { TestNode } from '../store/setup.ts';

export const DAY = 24 * 60 * 60 * 1000;

/** What the program connects to the link. */
export class FakeServer implements PublicServer {
  status: LinkStatus | null = null;
  state: Certificate;
  readonly paired: PairingCode[] = [];
  /** What was typed, at each pairing and each change. */
  readonly addresses: string[] = [];
  /** What was said at each unpairing. */
  readonly exposed: boolean[] = [];
  problem: Error | null = null;

  constructor(private readonly node: TestNode) {
    const validUntil = node.clock.time + 90 * DAY;
    this.state = { state: 'ready', validUntil, source: 'files' };
  }

  link(): LinkStatus | null {
    return this.status;
  }

  certificate(): Certificate {
    return this.state;
  }

  async pair(code: PairingCode, address: string): Promise<void> {
    if (this.problem !== null) throw this.problem;
    this.paired.push(code);
    this.addresses.push(address);
    await this.node.pair();
    this.status = linkUp(this.node.clock.time);
  }

  changeAddress(address: string): Promise<boolean> {
    if (this.problem !== null) return Promise.reject(this.problem);
    if (this.status === null) return Promise.resolve(false);
    this.addresses.push(address);
    this.status = { ...this.status, address };
    return Promise.resolve(true);
  }

  checks = 0;
  checkNow(): Promise<boolean> {
    this.checks++;
    return Promise.resolve(this.status !== null);
  }

  async unpair(isExposed: boolean): Promise<void> {
    this.exposed.push(isExposed);
    this.status = null;
    await this.node.sql('DELETE FROM log');
    await this.node.sql('UPDATE node SET paired = 0');
  }
}

export function linkUp(now: number): LinkStatus {
  return {
    state: 'up',
    address: '203.0.113.7',
    port: 8443,
    unanswered: false,
    since: now,
    checking: false,
    nextCheck: now + 5 * 60_000,
    lastSync: now,
    inSync: true,
    problem: null,
    waits: null,
    clockDifference: 0,
    changes: [{ at: now, state: 'up' }],
  };
}

export class FakeExchange implements Exchange {
  result: Found = {
    waiting: false,
    unrecoverable: [],
    asked: false,
    lostDevices: 0,
    differences: [],
  };

  found(): Found {
    return this.result;
  }

  acceptLoss(): Promise<void> {
    this.result = { ...this.result, unrecoverable: [] };
    return Promise.resolve();
  }

  retries = 0;
  retry(): void {
    this.retries++;
  }

  forget(): void {
    this.result = { ...this.result, lostDevices: 0, differences: [] };
  }
}

type Options<Name extends RouteName> =
  & { path?: string[]; query?: string }
  & (Routes[Name]['request'] extends null ? { body?: undefined }
    : { body: Routes[Name]['request'] });

export type Raw = { status: number; text: string; headers: Headers };

/** One browser with its cookies. */
export class Browser {
  cookie: string | null = null;
  constructor(readonly web: Web, readonly userAgent = 'Firefox/1 Linux') {}

  /** Exactly this request, except the cookie. */
  async send(
    method: string,
    path: string,
    { body, headers = {} }: {
      body?: string;
      headers?: Record<string, string>;
    } = {},
  ): Promise<Raw> {
    const response = await fetch(`${this.web.origin}/api/v1${path}`, {
      method,
      body,
      headers: {
        'user-agent': this.userAgent,
        ...(this.cookie === null ? {} : { cookie: this.cookie }),
        ...headers,
      },
    });
    const text = await response.text();
    const set = response.headers.get('set-cookie');
    if (set !== null) {
      const pair = set.split(';')[0];
      this.cookie = pair.endsWith('=') ? null : pair;
    }
    return { status: response.status, text, headers: response.headers };
  }

  raw<Name extends RouteName>(
    name: Name,
    { path = [], query = '', body }: {
      path?: string[];
      query?: string;
      body?: unknown;
    } = {},
  ): Promise<Raw> {
    const [method, pattern] = name.split(' ');
    const parts = [...path];
    const filled = pattern.replace(
      /:[a-z]+/g,
      () => encodeURIComponent(parts.shift() ?? 'nothing'),
    );
    return this.send(method, filled + query, {
      headers: method === 'GET' ? {} : { origin: this.web.origin },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async call<Name extends RouteName>(
    name: Name,
    ...[options]: Routes[Name]['request'] extends null ? [Options<Name>?]
      : [Options<Name>]
  ): Promise<Routes[Name]['answer']> {
    const { status, text } = await this.raw(name, options);
    if (status >= 300) throw new Error(`${name}: ${status} ${text}`);
    return status === 204 ? null : JSON.parse(text);
  }

  async refused<Name extends RouteName>(
    name: Name,
    code: ErrorCode,
    options: { path?: string[]; query?: string; body?: unknown } = {},
  ): Promise<Failure> {
    const { text } = await this.raw(name, options);
    const failure = JSON.parse(text) as Failure;
    assertEquals(failure.error, code, `${name}: ${text}`);
    return failure;
  }

  async signIn(username: string, password: string): Promise<SignedIn> {
    return await this.call('POST /session', { body: { username, password } });
  }
}

export type WebOptions = {
  rounds?: number;
  name?: string | null;
  reserve?: Reserve;
  sign?: AdministrationOptions['sign'];
};

export class Web implements AsyncDisposable {
  readonly #http: Deno.HttpServer<Deno.NetAddr>;
  /** How often a clean-up was asked for. */
  cleanUps = 0;

  private constructor(
    readonly node: TestNode,
    readonly home: Administration,
    readonly server: FakeServer,
    readonly exchange: FakeExchange,
    handler: (
      request: Request,
      remoteAddress: string,
    ) => Response | Promise<Response>,
  ) {
    const quiet = { port: 0, hostname: '127.0.0.1', onListen: () => {} };
    this.#http = Deno.serve(
      quiet,
      (request, { remoteAddr }) => handler(request, remoteAddr.hostname),
    );
  }

  static async open(
    {
      rounds = 1,
      name = 'sync.vale.example',
      reserve,
      sign = () => null,
    }: WebOptions = {},
  ): Promise<Web> {
    // Until everything is there, nobody else can close what is open.
    await using parts = new AsyncDisposableStack();
    const node = parts.use(new TestNode({ reserve }));
    const server = new FakeServer(node);
    const exchange = new FakeExchange();
    const home = await Administration.open({
      store: node.store,
      server,
      exchange,
      address: name === null ? null : { name, port: 443 },
      version: '1.2.3',
      installation: 'docker',
      rounds,
      cleanUp: () => web.cleanUps++,
      sign,
    });
    parts.defer(() => home.close());
    const api = await createApi(home);
    const { profiles } = home;
    const handover = createHandover({ profiles, clock: node.store.clock });
    const web: Web = new Web(
      node,
      home,
      server,
      exchange,
      (request, remoteAddress) =>
        isHandoverRequest(new URL(request.url).pathname)
          ? handover(request, { remoteAddress })
          : api(request),
    );
    parts.move();
    return web;
  }

  get origin(): string {
    return `http://127.0.0.1:${this.#http.addr.port}`;
  }

  /** What a phone gets on which nobody has signed in. `path` is the whole path of an address. */
  async phone(path: string, init?: RequestInit): Promise<Raw> {
    const response = await fetch(`${this.origin}${path}`, init);
    const { status, headers } = response;
    return { status, text: await response.text(), headers };
  }

  browser(userAgent?: string): Browser {
    return new Browser(this, userAgent);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.#http.shutdown();
    this.home.close();
    await this.node[Symbol.asyncDispose]();
  }
}

export type Household = {
  web: Web;
  mara: { browser: Browser; id: Id };
  jun: { browser: Browser; id: Id };
  /** Mara's calendar, which Jun does not have. */
  family: Id;
};

export const PASSWORD = 'correct horse';

/** Mara is the admin and Jun a member. Both are signed in. */
export async function household(options: WebOptions = {}): Promise<Household> {
  await using parts = new AsyncDisposableStack();
  const web = parts.use(await Web.open(options));
  const mara = web.browser();
  const { person } = await mara.call('POST /setup', {
    body: {
      code: web.home.setupCode!,
      person: { name: 'Mara Vale', username: 'mara', password: PASSWORD },
      calendar: { name: 'Family', color: '#108176' },
    },
  });
  const { id } = await mara.call('POST /people', {
    body: { name: 'Jun Vale', username: 'jun', password: PASSWORD },
  });
  const jun = web.browser('Safari/1 iPhone');
  await jun.signIn('jun', PASSWORD);
  const all = await mara.call('GET /collections');
  parts.move();
  return {
    web,
    mara: { browser: mara, id: person.id },
    jun: { browser: jun, id },
    family: all.find(({ name }) => name === 'Family')!.id,
  };
}
