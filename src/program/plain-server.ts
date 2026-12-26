// Plain HTTP, for the web pages on the home network.
import type { PublicHandler } from '#altay/net/public-server.ts';
import { listening } from './start-error.ts';

export type PlainServer = AsyncDisposable & { port: number };

const FINISH_MS = 5_000;

export async function startPlainServer(options: {
  hostname: string;
  port: number;
  handler: PublicHandler;
  report: (error: unknown) => void;
  /** How long closing lets running requests finish. */
  finishMs?: number;
}): Promise<PlainServer> {
  const { hostname, port, handler, report, finishMs = FINISH_MS } = options;
  const cut = new AbortController();
  const server = await listening('http.port', port, () =>
    Deno.serve({
      hostname,
      port,
      signal: cut.signal,
      onListen() {},
      onError(error) {
        report(error);
        return new Response(null, { status: 500 });
      },
    }, (request, { remoteAddr }) =>
      handler(request, { remoteAddress: remoteAddr.hostname })));
  return {
    port: server.addr.port,
    async [Symbol.asyncDispose]() {
      const timer = setTimeout(() => cut.abort(), finishMs);
      await server.shutdown();
      clearTimeout(timer);
    },
  };
}
