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

/** RFC 9110, section 8.8.3: no blanks and no control characters inside. */
export const OPAQUE_TAG = '"[\\x21\\x23-\\x7e\\x80-\\xff]*"';

/** `tag` keeps its quotes. `null` when the text is not a list of entity tags. */
export function parseEntityTags(text: string): EntityTag[] | null {
  const tags: EntityTag[] = [];
  const pattern = new RegExp(
    `[ \\t]*(?:(W/)?(${OPAQUE_TAG})[ \\t]*)?(,|$)`,
    'y',
  );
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

/** What must hold when both conditions must hold. An empty `match` can never hold. */
export function bothConditions(a: Condition, b: Condition): Condition {
  const both: Condition = {};
  const match = bothMatch(a.match, b.match);
  if (match !== undefined) both.match = match;
  const noneMatch = bothNoneMatch(a.noneMatch, b.noneMatch);
  if (noneMatch !== undefined) both.noneMatch = noneMatch;
  const token = a.token ?? b.token;
  if (token !== undefined) both.token = token;
  return both;
}

type Tags = '*' | string[] | undefined;

function bothMatch(a: Tags, b: Tags): Tags {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.filter((tag) => b.includes(tag));
  }
  return Array.isArray(a) ? a : b ?? a;
}

function bothNoneMatch(a: Tags, b: Tags): Tags {
  if (a === '*' || b === '*') return '*';
  return a === undefined || b === undefined ? a ?? b : [...a, ...b];
}

/** RFC 4918, section 10.6. */
export function overwriteOf(headers: Headers): boolean {
  const value = headers.get('overwrite')?.trim().toUpperCase() ?? 'T';
  if (value !== 'T' && value !== 'F') throw new DavError(400);
  return value === 'T';
}

/**
 * The path in `Destination`. Scheme and port do not count, because the app may see
 * others than the server does. The host must be ours (RFC 4918, section 9.9.4: 502).
 */
export function destinationOf(request: Request): string {
  const text = request.headers.get('destination')?.trim();
  if (!text) throw new DavError(400);
  const isPath = text.startsWith('/') && !text.startsWith('//');
  // A path can name a host too: the parser reads a backslash as a slash and leaves tabs out.
  const url = URL.parse(text, isPath ? request.url : undefined);
  if (url === null || !/^https?:$/.test(url.protocol)) throw new DavError(400);
  const own = [
    new URL(request.url).hostname,
    ...(request.headers.get('x-forwarded-host') ?? '').split(',')
      .map((host) => URL.parse(`http://${host.trim()}`)?.hostname),
  ];
  if (!own.includes(url.hostname)) throw new DavError(502);
  return url.pathname;
}
