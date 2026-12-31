// A Facade link server on a random port of this machine, with handlers that a test can replace.
import { request as httpRequest } from 'node:http';
import type { State } from '#altay/contract/revision.ts';
import {
  createLinkCredential,
  type Credential,
  pinOfCertificate,
} from '#altay/net/certificate.ts';
import type { AllPage, CallName, RequestOf } from '#altay/net/link-calls.ts';
import { connectPinned, LinkClient } from '#altay/net/link-client.ts';
import {
  type LinkHandlers,
  type LinkServer,
  startLinkServer,
} from '#altay/net/link-server.ts';
import {
  Pairing,
  type PairingState,
  type PairingStore,
} from '#altay/net/pairing.ts';
import type { LinkPeer } from '#altay/net/pairing-code.ts';
import type { Listen, WakeTimes } from '#altay/net/wake-stream.ts';

export const HOME = 'h'.repeat(26);
export const FACADE = 'f'.repeat(26);
export const RUN = 'r'.repeat(26);

export class MemoryPairingStore implements PairingStore {
  state: PairingState = { secret: null, peer: null };
  read() {
    return structuredClone(this.state);
  }
  write(state: PairingState) {
    this.state = structuredClone(state);
  }
}

export const emptyState = (): State => ({
  time: 1,
  head: null,
  processed: null,
  confirmed: null,
  runs: [],
  peerRuns: [],
});

export const emptyPage = (): AllPage => ({
  devices: [],
  removed: { devices: [], collections: [], cleared: [] },
  revisions: [],
  refused: [],
  next: null,
});

export const defaults: LinkHandlers = {
  hello: () => ({ filled: false, ...emptyState() }),
  changes: () => ({
    entries: [],
    through: null,
    head: null,
    ask: 0,
    time: 1,
    seen: [],
    seenTo: 0,
  }),
  push: () => ({ processed: null }),
  all: emptyPage,
  merge: () => ({}),
  resume: () => ({}),
  getTls: () => ({
    state: 'none',
    name: null,
    chain: null,
    keyPin: null,
    notAfter: null,
    error: null,
    nextTry: null,
  }),
  putTls: () => ({}),
};

export type Fixture = {
  store: MemoryPairingStore;
  pairing: Pairing;
  server: LinkServer;
  peer: LinkPeer;
  home: Credential;
  homePin: string;
  reports: [string, unknown][];
  client(credential?: Credential): OneByOne;
};

export async function withLink(
  options: {
    handlers?: Partial<LinkHandlers>;
    paired?: boolean;
    now?: () => number;
    listen?: Listen;
    wakeTimes?: WakeTimes;
  },
  run: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const facade = await createLinkCredential();
  const home = await createLinkCredential();
  const homePin = pinOfCertificate(home.cert);
  const store = new MemoryPairingStore();
  const pairing = new Pairing(store, FACADE, options.now);
  if (options.paired) {
    store.write({ secret: null, peer: { pin: homePin, node: HOME } });
  }
  const reports: [string, unknown][] = [];
  const server = await startLinkServer({
    hostname: '127.0.0.1',
    port: 0,
    credential: facade,
    pairing,
    handlers: { ...defaults, ...options.handlers },
    listen: options.listen ?? (() => () => {}),
    wakeTimes: options.wakeTimes,
    report: (call, error) => reports.push([call, error]),
  });
  const peer = {
    url: `https://127.0.0.1:${server.port}`,
    pin: pinOfCertificate(facade.cert),
  };
  try {
    await run({
      store,
      pairing,
      server,
      peer,
      home,
      homePin,
      reports,
      client: (credential = home) =>
        new OneByOne(new LinkClient(peer, credential)),
    });
  } finally {
    await server.close();
  }
}

export type Raw = {
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
};

/** A request that need not follow the protocol. Returns the status and the error code. */
export async function raw(
  peer: LinkPeer,
  credential: Partial<Credential>,
  { method = 'POST', path, headers = {}, body }: Raw,
): Promise<{ status: number; error?: string; message?: string }> {
  const socket = await connectPinned(
    peer,
    credential as Credential,
    AbortSignal.timeout(10_000),
  );
  try {
    return await new Promise((resolve, reject) => {
      const request = httpRequest({
        createConnection: () => socket,
        method,
        path,
        headers: { host: 'facade', ...headers },
      }, (response) => {
        let text = '';
        response.on('data', (chunk) => text += chunk);
        response.on(
          'end',
          () => resolve({ status: response.statusCode!, ...JSON.parse(text) }),
        );
        response.on('error', reject);
      });
      request.on('error', reject);
      request.end(body);
    });
  } finally {
    socket.destroy();
  }
}

/** Each call as a visit of its own, for tests that are not about visits. */
export class OneByOne {
  constructor(readonly link: LinkClient) {}
  hello(state: State, signal?: AbortSignal) {
    return this.link.visit((calls) => calls.hello(state), signal);
  }
  call<Name extends Exclude<CallName, 'hello'>>(
    name: Name,
    request: RequestOf<Name>,
    signal?: AbortSignal,
  ) {
    return this.link.visit((calls) => calls.call(name, request), signal);
  }
}
