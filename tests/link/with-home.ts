// Home's side of the link with a real Facade behind a network of its own, on a clock that the test moves.
import {
  HomeLink,
  type HomeLinkOptions,
  type LinkStatus,
  type LinkTransport,
} from '#altay/link/home.ts';
import { LinkFailure } from '#altay/net/link-error.ts';
import { StoredPairing } from '#altay/store/link/keep.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { FacadeLink } from '#altay/link/facade.ts';
import { PAGE_LIMITS, type PageLimits } from '#altay/store/link/limits.ts';
import type { Reserve } from '#altay/store/reserve.ts';
import { TestNode } from '../store/setup.ts';
import { idle } from './idle.ts';
import { SimNetwork, SimTime } from './network.ts';

const PEER = { url: 'https://facade:1', pin: 'pin', node: 'a'.repeat(26) };

export type Parts = {
  home: TestNode;
  facade: TestNode;
  link: HomeLink;
  time: SimTime;
  /** The names of the calls so far. Reading forgets them. */
  calls: () => string[];
  /** How many visits there were since this was read last. */
  visits: () => number;
  /** Makes the next calls of this name fail. */
  failWith: (name: string, error: unknown) => void;
  reports: unknown[];
  /** Also what was sent long after it was asked for. */
  arrive: () => Promise<void>;
  network: SimNetwork;
  /** What was said about the wake signal. */
  news: string[];
  /** Is each connection lost that begins beside the wake signal? And how many were. */
  isLost: { beside: boolean; count: number };
  /** What apps do just before each call of Home, also in the middle of a visit. */
  meanwhile: { run: ((name: string) => Promise<void>) | null };
  /** What happens while a visit makes its connection. */
  connecting: { run: (() => Promise<void>) | null };
};

export async function withHome(
  work: (parts: Parts) => Promise<void>,
  onStatus?: (status: LinkStatus, link: HomeLink) => void,
  errand?: HomeLinkOptions['errand'],
  hasWake = false,
  reserve: Reserve | null = null,
  limits: PageLimits = PAGE_LIMITS,
): Promise<void> {
  await using home = new TestNode({ catchUpLimit: 1e9, reserve });
  await using facade = new TestNode({ role: 'facade', catchUpLimit: 1e9 });
  const time = new SimTime(0);
  new StoredPairing(facade.store).write({
    secret: null,
    peer: { pin: 'pin', node: PEER.node },
  });
  const store = new LinkStore(home.store, limits);
  await store.pair(PEER);
  const other = new FacadeLink(
    new LinkStore(facade.store, limits),
    time.timing.steady,
  );
  const network = new SimNetwork({
    isInvalid: () => false,
    lieInHello: (answer) => answer,
    lieInAll: () => {},
    lieInChanges: () => {},
    note: () => {},
  }, hasWake);
  network.connectFacade(other.handlers, other.listen);
  network.up = true;
  const { transport: inner, wake } = network.transports();
  const calls: string[] = [];
  let visits = 0;
  const failures = new Map<string, unknown>();
  const arrive = async () => {
    while (network.queue.length > 0) {
      network.deliver(network.take(0)!);
      await idle();
    }
  };
  /** Everything arrives at once. */
  const deliver = <T>(name: string, send: () => Promise<T>): Promise<T> => {
    if (name === 'visit') visits++;
    else calls.push(name);
    const error = failures.get(name);
    if (error instanceof Promise) return error;
    if (error) return Promise.reject(error);
    const answer = send();
    void arrive();
    return answer;
  };
  const isLost = { beside: false, count: 0 };
  const meanwhile: Parts['meanwhile'] = { run: null };
  const connecting: Parts['connecting'] = { run: null };
  const transport: LinkTransport = {
    visit: (work, signal) =>
      deliver(
        'visit',
        () => {
          if (isLost.beside && network.isListening) {
            isLost.count++;
            const error = new LinkFailure('unreachable', 'silent');
            return Promise.reject(error);
          }
          return inner.visit(async (bare) => {
            await connecting.run?.();
            return await work({
              hello: (state) => deliver('hello', () => bare.hello(state)),
              call: async (name, request) => {
                await meanwhile.run?.(name);
                return await deliver(name, () => bare.call(name, request));
              },
            });
          }, signal);
        },
      ),
  };
  const reports: unknown[] = [];
  const news: string[] = [];
  const link: HomeLink = new HomeLink({
    onStatus: (status) => onStatus?.(status, link),
    errand,
    store,
    transport,
    wake,
    onWake: ({ state }) => news.push(state),
    timing: time.timing,
    report: (error) => reports.push(error),
  });
  try {
    await work({
      home,
      facade,
      link,
      time,
      reports,
      arrive,
      network,
      news,
      isLost,
      meanwhile,
      connecting,
      calls: () => calls.splice(0),
      visits: () => {
        const count = visits;
        visits = 0;
        return count;
      },
      failWith: (name, error) =>
        error === null ? failures.delete(name) : failures.set(name, error),
    });
  } finally {
    network.abandon();
    await link.close();
    other.close();
    await idle(); // Reads that still wait give up, and look at the store once more.
  }
}

/** Enough for a whole exchange. */
export async function rest(): Promise<void> {
  for (let i = 0; i < 30; i++) await idle();
}
