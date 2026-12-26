// Port 80 of the Facade. It answers the question of the certificate authority and nothing else.
const PREFIX = '/.well-known/acme-challenge/';

export type Answer = {
  token: string;
  authorization: string;
  /** It is not given from this time on. */
  until: number;
};

export class Challenges {
  #open: (Answer & { host: string }) | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  /** There is one name with one question at a time. `null` gives no answer any more. */
  show(host: string, answer: Answer | null): void {
    this.#open = answer && { ...answer, host };
  }

  answer(request: Request): Response {
    const headers = { 'cache-control': 'no-store' };
    const { host, pathname, search } = new URL(request.url);
    const open = this.#open;
    // `URL` leaves out port 80.
    if (
      !open || this.now() >= open.until || request.method !== 'GET' ||
      host !== open.host || pathname !== PREFIX + open.token || search
    ) {
      return new Response(null, { status: 404, headers });
    }
    return new Response(open.authorization, {
      headers: { ...headers, 'content-type': 'application/octet-stream' },
    });
  }
}

export function startChallengeServer(
  options: { hostname: string; port: number; challenges: Challenges },
): { port: number; close(): Promise<void> } {
  const server = Deno.serve({
    hostname: options.hostname,
    port: options.port,
    onListen() {},
    onError: () => new Response(null, { status: 400 }),
  }, (request) => options.challenges.answer(request));
  return { port: server.addr.port, close: () => server.shutdown() };
}
