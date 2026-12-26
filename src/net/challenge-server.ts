// Port 80 of the Facade. It answers the question of the certificate authority and nothing else.
const PREFIX = '/.well-known/acme-challenge/';

export class Challenges {
  readonly #open = new Map<string, { host: string; authorization: string }>();

  /** Answers for this token until the returned function is called. */
  show(host: string, token: string, authorization: string): () => void {
    const path = PREFIX + token;
    const entry = { host, authorization };
    this.#open.set(path, entry);
    return () => {
      if (this.#open.get(path) === entry) this.#open.delete(path);
    };
  }

  answer(request: Request): Response {
    const headers = { 'cache-control': 'no-store' };
    const { host, pathname, search } = new URL(request.url);
    const entry = this.#open.get(pathname);
    // `URL` leaves out port 80.
    if (request.method !== 'GET' || search || entry?.host !== host) {
      return new Response(null, { status: 404, headers });
    }
    return new Response(entry.authorization, {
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
