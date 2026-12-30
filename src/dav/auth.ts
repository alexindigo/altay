// Basic authentication (RFC 7617) with a challenge on every request without a valid login.
import { decodeBase64 } from '@std/encoding/base64';
import type { Session, Vault } from '#altay/contract/vault.ts';
import { decodeSegment } from './paths.ts';

export type Login = { username: string; password: string };

export const CHALLENGE = 'Basic realm="Altay", charset="UTF-8"';

/** The body that comes with a request without login is read, to keep the connection. */
export const MAX_SKIPPED_BYTES = 8 * 1024 * 1024;

export function parseLogin(header: string | null): Login | null {
  const match = /^basic +([a-z0-9+/=]+) *$/i.exec(header ?? '');
  if (match === null) return null;
  let bytes: Uint8Array;
  try {
    bytes = decodeBase64(match[1]);
  } catch {
    return null;
  }
  const text = decodeCredentials(bytes);
  const colon = text.indexOf(':');
  if (colon < 1) return null;
  return {
    username: plainUsername(text.slice(0, colon)),
    password: text.slice(colon + 1),
  };
}

/** Apps that ignore the `charset` of the challenge send Latin-1. */
function decodeCredentials(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('latin1').decode(bytes);
  }
}

/** iOS 18.4 sent the username percent-encoded, for example `%40` for `@`. */
export function plainUsername(username: string): string {
  return /%[0-9a-f]{2}/i.test(username)
    ? decodeSegment(username) ?? username
    : username;
}

export async function authenticate(
  vault: Vault,
  headers: Headers,
  address?: string,
): Promise<Session | null> {
  const login = parseLogin(headers.get('authorization'));
  return login === null
    ? null
    : await vault.unlock(login.username, login.password, address);
}

export function challenge(): Response {
  return new Response(null, {
    status: 401,
    headers: { 'www-authenticate': CHALLENGE, 'cache-control': 'no-store' },
  });
}
