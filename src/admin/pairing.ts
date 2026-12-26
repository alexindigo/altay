// Pairing as the pages see it: which mistakes the admin can do something about.
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import { decodePairingCode } from '#altay/net/pairing-code.ts';
import type { PublicServer } from './ports.ts';
import { Refusal } from './refusal.ts';
import type { ErrorCode, RemoveServer } from './types.ts';

export async function pairServer(
  server: PublicServer,
  text: string,
): Promise<void> {
  if (server.link() !== null) throw new Refusal('already_paired');
  const code = decodePairingCode(text);
  if (code === null) throw new Refusal('bad_pairing_code', { field: 'code' });
  try {
    await server.pair(code);
  } catch (error) {
    throw refusalOf(error) ?? error;
  }
}

export async function unpairServer(
  server: PublicServer,
  { exposed }: RemoveServer,
): Promise<void> {
  if (server.link() === null) throw new Refusal('not_paired');
  await server.unpair(exposed);
}

function refusalOf(error: unknown): Refusal | null {
  if (error instanceof LinkFailure) {
    const codes: Record<LinkFailure['reason'], ErrorCode> = {
      unreachable: 'server_unreachable',
      // It has made itself a new key since it showed this code.
      wrong_peer: 'pairing_expired',
      bad_answer: 'server_version',
    };
    return new Refusal(codes[error.reason]);
  }
  if (!(error instanceof LinkError)) return null;
  switch (error.code) {
    case 'bad_secret':
      return new Refusal('pairing_expired');
    case 'paired':
      return new Refusal('server_taken');
    case 'version_unsupported':
    case 'bad_request':
      return new Refusal('server_version');
    default:
      return new Refusal('server_unreachable');
  }
}
