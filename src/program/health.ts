// `altay health`: does the Altay on this machine answer? For Docker and for scripts.
import type { Address } from './settings.ts';

/** Answered on the plain port. `routing.ts` says who may ask. */
export const HEALTH = '/health';

const LIMIT_MS = 5_000;

/** Where this machine reaches a server that listens there. */
export function localUrl({ bind, port }: Address): string {
  const host = bind === '0.0.0.0' ? '127.0.0.1' : bind === '::' ? '::1' : bind;
  return `http://${host.includes(':') ? `[${host}]` : host}:${port}${HEALTH}`;
}

export async function isHealthy(address: Address): Promise<boolean> {
  try {
    const answer = await fetch(localUrl(address), {
      signal: AbortSignal.timeout(LIMIT_MS),
      redirect: 'error',
    });
    await answer.body?.cancel();
    return answer.status === 200;
  } catch {
    return false;
  }
}
