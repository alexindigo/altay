// `GET /p/<code>`: the profile, for a phone on which nobody has signed in. The code is the only key. It opens one
// profile and nothing else: this looks at no cookie and sets none.
import { createHash } from 'node:crypto';
import type { PublicHandler } from '#altay/net/public-server.ts';
import { HEADERS } from './handler.ts';
import type { Profiles } from './profile.ts';
import { Tries } from './tries.ts';

export const ROOT = '/p/';

/** Whether a request belongs here. */
export function isHandoverRequest(pathname: string): boolean {
  return pathname.startsWith(ROOT);
}

export function handoverPath(code: string): string {
  return ROOT + code;
}

/**
 * More than people need who mistype, also when a whole family has one address, as behind the network of a container.
 * Whoever has many addresses still has 52 bits to guess in minutes.
 */
export const WRONG_CODES = 30;

const STYLE = 'body{font:1.1rem/1.5 system-ui,sans-serif;margin:2rem auto;' +
  'max-width:32rem;padding:0 1.25rem}h1{font-size:1.6rem;line-height:1.2}' +
  ':root{color-scheme:light dark}';

/** Somebody reads it on the phone. It is the same for a wrong code, for an old one and during a pause. */
const NOTHING_HERE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Altay</title>
<style>${STYLE}</style>
<h1>This address does not work</h1>
<p>Its time is over, or it was not typed correctly.</p>
<p>Go back to the page of Altay where you found it and choose <strong>New address</strong>. If that page is closed, open the device in Altay and choose <strong>Set up again</strong>.</p>
<p>After many wrong addresses, Altay refuses all of them for 15 minutes.</p>
</html>
`;

const PROTECTION = {
  ...HEADERS,
  'referrer-policy': 'no-referrer',
  'content-security-policy': `default-src 'none'; style-src 'sha256-${
    createHash('sha256').update(STYLE).digest('base64')
  }'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
};

function nothingHere(method: string): Response {
  return new Response(method === 'HEAD' ? null : NOTHING_HERE, {
    status: 404,
    headers: { ...PROTECTION, 'content-type': 'text/html; charset=utf-8' },
  });
}

/** Answers everything that `isHandoverRequest` names. */
export function createHandover(
  { profiles, clock }: { profiles: Profiles; clock: () => number },
): PublicHandler {
  const tries = new Tries(clock, { tries: WRONG_CODES });
  return ({ method, url }, { remoteAddress = 'unknown' }) => {
    // HEAD would begin the last minutes of a profile without showing it.
    if (method !== 'GET') return nothingHere(method);
    if (tries.begin(remoteAddress) !== null) return nothingHere(method);
    const text = profiles.take(codeIn(new URL(url).pathname));
    if (text === null) return nothingHere(method);
    tries.forget(remoteAddress);
    return new Response(text, {
      headers: {
        ...PROTECTION,
        'content-type': 'application/x-apple-aspen-config',
        'content-disposition': 'attachment; filename="altay.mobileconfig"',
      },
    });
  };
}

function codeIn(pathname: string): string {
  try {
    return decodeURIComponent(pathname.slice(ROOT.length));
  } catch {
    return '';
  }
}
