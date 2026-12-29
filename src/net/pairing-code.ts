// The code that the admin copies from the Facade to Home. See section 8.2. The web pages read it too, so nothing here
// needs more than a browser has.
import { placeOf, urlOf } from './link-address.ts';

/** Where Home connects, and the pin of the Facade's link key. */
export type LinkPeer = { url: string; pin: string };

/**
 * What the Facade says about itself. `name` is the public name, only to be shown: Home cannot find the Facade by it
 * (amendment 31).
 */
export type PairingCode = {
  name: string;
  port: number;
  pin: string;
  secret: string;
};

export const isPin = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(value);

/** `https://host:port` and nothing else, or `null`. */
export function linkOrigin(text: unknown): string | null {
  const url = typeof text === 'string' ? URL.parse(text) : null;
  return url?.protocol === 'https:' && url.hostname && !url.username &&
      !url.password && url.pathname === '/' && !url.search && !url.hash
    ? url.origin
    : null;
}

export const encodePairingCode = (
  { name, port, pin, secret }: PairingCode,
): string =>
  btoa(JSON.stringify({ url: urlOf({ address: name, port }), pin, secret }));

/** Ignores white space, which copying can add. `null` for anything that is not a code. */
export function decodePairingCode(text: string): PairingCode | null {
  try {
    const bytes = Uint8Array.from(
      atob(text.replace(/\s/g, '')),
      (one) => one.charCodeAt(0),
    );
    const value = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    );
    const url = linkOrigin(value?.url);
    if (
      !url || !isPin(value.pin) || typeof value.secret !== 'string' ||
      !/^[a-z2-7]{32}$/.test(value.secret)
    ) return null;
    const { address: name, port } = placeOf(url);
    return { name, port, pin: value.pin, secret: value.secret };
  } catch {
    return null;
  }
}
