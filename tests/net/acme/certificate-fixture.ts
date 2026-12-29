// The Facade's certificate with a fake authority, a fake clock and waits that take no time.
import {
  createPrivateKeyPem,
  type Credential,
} from '#altay/net/certificate.ts';
import {
  Challenges,
  startChallengeServer,
} from '#altay/net/challenge-server.ts';
import type { PutTlsRequest } from '#altay/net/link-calls.ts';
import {
  type CertificateState,
  type CertificateStore,
  noCertificate,
  PublicCertificate,
  type PublicCertificateOptions,
} from '#altay/net/public-certificate.ts';
import { CHALLENGE_PATH, type FakeCa, startFakeCa } from './fake-ca.ts';

export const NAME = 'dav.example.org';

/** One GET with a `Host` of choice. */
export async function getOverHttp(
  port: number,
  host: string,
  path: string,
  hostname = '127.0.0.1',
): Promise<{ status: number; text: string }> {
  using connection = await Deno.connect({ hostname, port });
  await connection.write(new TextEncoder().encode(
    `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
  ));
  const answer = await new Response(connection.readable).text();
  const [head, ...body] = answer.split('\r\n\r\n');
  return { status: Number(head.slice(9, 12)), text: body.join('') };
}

export class MemoryCertificateStore implements CertificateStore {
  state: CertificateState = noCertificate();
  read() {
    return structuredClone(this.state);
  }
  write(state: CertificateState) {
    this.state = structuredClone(state);
  }
}

export type CertificateFixture = {
  ca: FakeCa;
  clock: { now: number; waits: number[] };
  store: MemoryCertificateStore;
  certificate: PublicCertificate;
  published: Credential[];
  reports: unknown[];
  request: PutTlsRequest;
  /** The status that port 80 gives for the token now. */
  askPort80(): Promise<number>;
  /** As after a restart, with the same store. */
  restart(change?: Partial<PublicCertificateOptions>): PublicCertificate;
};

export async function withCertificate(
  run: (fixture: CertificateFixture) => Promise<void>,
  now = Date.UTC(2026, 5, 1),
): Promise<void> {
  const clock = { now, waits: [] as number[] };
  const challenges = new Challenges(() => clock.now);
  const port80 = startChallengeServer({
    hostname: '127.0.0.1',
    port: 0,
    challenges,
  });
  const ca = await startFakeCa({
    now: () => clock.now,
    probe: async (name, path) => {
      const { status, text } = await getOverHttp(port80.port, name, path);
      if (status !== 200) throw new Error('unauthorized');
      return text;
    },
  });
  const store = new MemoryCertificateStore();
  const published: Credential[] = [];
  const reports: unknown[] = [];
  const restart = (change: Partial<PublicCertificateOptions> = {}) =>
    new PublicCertificate({
      store,
      challenges,
      onChange: (credential) => published.push(credential),
      report: (error) => reports.push(error),
      directories: { production: ca.directory, staging: ca.directory },
      roots: ca.roots,
      now: () => clock.now,
      sleep: (ms) => {
        clock.waits.push(ms);
        clock.now += ms;
        return Promise.resolve();
      },
      ...change,
    });
  const certificate = restart();
  const request: PutTlsRequest = {
    name: NAME,
    key: await createPrivateKeyPem(),
    mode: 'staging',
  };
  try {
    await run({
      ca,
      clock,
      store,
      certificate,
      published,
      reports,
      request,
      restart,
      askPort80: async () =>
        (await getOverHttp(port80.port, NAME, CHALLENGE_PATH)).status,
    });
  } finally {
    await certificate.close();
    await port80.close();
    await ca.close();
  }
}
