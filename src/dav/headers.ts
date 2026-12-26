// Request headers of HTTP and WebDAV.
import type { Condition } from '#altay/contract/vault.ts';
import { DavError } from './http.ts';

export type Depth = '0' | '1' | 'infinity';

export function depthOf(headers: Headers, missing: Depth): Depth {
  const value = headers.get('depth')?.trim().toLowerCase();
  if (value === undefined) return missing;
  if (value === '0' || value === '1' || value === 'infinity') return value;
  throw new DavError(400);
}

export type EntityTag = { weak: boolean; tag: string };

/** `tag` keeps its quotes. `null` when the text is not a list of entity tags. */
export function parseEntityTags(text: string): EntityTag[] | null {
  const tags: EntityTag[] = [];
  const pattern = /[ \t]*(?:(W\/)?("[^"]*")[ \t]*)?(,|$)/y;
  while (pattern.lastIndex < text.length || tags.length === 0) {
    const match = pattern.exec(text);
    if (match === null) return null;
    if (match[2] !== undefined) {
      tags.push({ weak: match[1] !== undefined, tag: match[2] });
    }
    if (match[3] === '') break;
  }
  return tags.length > 0 ? tags : null;
}

function readTags(
  headers: Headers,
  name: string,
): '*' | EntityTag[] | undefined {
  const text = headers.get(name)?.trim();
  if (text === undefined) return undefined;
  if (text === '*') return '*';
  const tags = parseEntityTags(text);
  if (tags === null) throw new DavError(400);
  return tags;
}

/**
 * `If-Match` compares strongly, so a weak tag never matches. `If-None-Match` compares
 * weakly (RFC 9110, sections 13.1.1 and 13.1.2).
 */
export function conditionOf(headers: Headers): Condition {
  const condition: Condition = {};
  const match = readTags(headers, 'if-match');
  if (match !== undefined) {
    condition.match = match === '*'
      ? '*'
      : match.filter((entry) => !entry.weak).map((entry) => entry.tag);
  }
  const noneMatch = readTags(headers, 'if-none-match');
  if (noneMatch !== undefined) {
    condition.noneMatch = noneMatch === '*'
      ? '*'
      : noneMatch.map((entry) => entry.tag);
  }
  return condition;
}

/** RFC 4918, section 10.6. */
export function overwriteOf(headers: Headers): boolean {
  const value = headers.get('overwrite')?.trim().toUpperCase() ?? 'T';
  if (value !== 'T' && value !== 'F') throw new DavError(400);
  return value === 'T';
}

export type MediaType = { type: string; charset: string | null };

export function parseMediaType(text: string): MediaType {
  const [type, ...parameters] = text.split(';');
  let charset: string | null = null;
  for (const parameter of parameters) {
    const match = /^\s*charset\s*=\s*"?([^"\s]+)"?\s*$/i.exec(parameter);
    if (match !== null) charset = match[1].toLowerCase();
  }
  return { type: type.trim().toLowerCase(), charset };
}

/**
 * The path in `Destination`. Scheme and port do not count, because the app may see
 * others than the server does. The host must be ours (RFC 4918, section 9.9.4: 502).
 */
export function destinationOf(request: Request): string {
  const text = request.headers.get('destination')?.trim();
  if (!text) throw new DavError(400);
  if (text.startsWith('/') && !text.startsWith('//')) {
    return new URL(text, 'http://localhost').pathname;
  }
  const url = URL.parse(text);
  if (url === null || !/^https?:$/.test(url.protocol)) throw new DavError(400);
  const own = [
    new URL(request.url).hostname,
    ...(request.headers.get('x-forwarded-host') ?? '').split(',')
      .map((host) => URL.parse(`http://${host.trim()}`)?.hostname),
  ];
  if (!own.includes(url.hostname)) throw new DavError(502);
  return url.pathname;
}
