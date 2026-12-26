// The code that the admin copies from the Facade to Home. See section 8.2.
import { decodeBase64, encodeBase64 } from '@std/encoding/base64';
import { isPin } from './certificate.ts';

/** Where the Facade listens for Home, and the pin of its link key. */
export type LinkPeer = { url: string; pin: string };
export type PairingCode = LinkPeer & { secret: string };

/** `https://host:port` and nothing else, or `null`. */
export function linkOrigin(text: unknown): string | null {
  const url = typeof text === 'string' ? URL.parse(text) : null;
  return url?.protocol === 'https:' && url.hostname && !url.username &&
      !url.password && url.pathname === '/' && !url.search && !url.hash
    ? url.origin
    : null;
}

export const encodePairingCode = ({ url, pin, secret }: PairingCode) =>
  encodeBase64(new TextEncoder().encode(JSON.stringify({ url, pin, secret })));

/** Ignores white space, which copying can add. `null` for anything that is not a code. */
export function decodePairingCode(text: string): PairingCode | null {
  try {
    const value = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        decodeBase64(text.replace(/\s/g, '')),
      ),
    );
    const url = linkOrigin(value?.url);
    return url && isPin(value.pin) && typeof value.secret === 'string' &&
        /^[a-z2-7]{32}$/.test(value.secret)
      ? { url, pin: value.pin, secret: value.secret }
      : null;
  } catch {
    return null;
  }
}
