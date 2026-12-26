// The URLs of the DAV layer.
import type { CollectionType } from '#altay/contract/revision.ts';

export const ROOT = '/dav/';

/** Where apps look first (RFC 6764). They get an answer there, see `redirect`. */
const DISCOVERY = /^\/(\.well-known\/(caldav|carddav)\/?)?$/;

export type Target =
  | { kind: 'discovery'; href: string }
  | { kind: 'root' | 'principals' | 'unknown' }
  | { kind: 'homes'; type: CollectionType }
  | { kind: 'principal'; user: string }
  | { kind: 'home'; type: CollectionType; user: string }
  | { kind: 'collection'; type: CollectionType; user: string; path: string }
  | {
    kind: 'item';
    type: CollectionType;
    user: string;
    path: string;
    name: string;
  };

const FOLDER: Record<CollectionType, string> = {
  calendar: 'calendars',
  contacts: 'contacts',
};

/** `null` for text that is not valid percent-encoded UTF-8. */
export function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * The path of a collection as the store knows it. Apple apps choose upper case UUIDs
 * for new calendars, the store has lower case only, so case does not count here.
 */
export function collectionPath(segment: string): string {
  return segment.toLowerCase();
}

export function isCollectionPath(path: string): boolean {
  return /^[a-z0-9-]{1,64}$/.test(path);
}

/** `pathname` is still percent-encoded. */
export function parsePath(pathname: string): Target {
  const unknown: Target = { kind: 'unknown' };
  if (DISCOVERY.test(pathname)) return { kind: 'discovery', href: pathname };
  if (pathname !== '/dav' && !pathname.startsWith(ROOT)) return unknown;
  const raw = pathname.slice(ROOT.length).split('/');
  const slash = raw.at(-1) === '';
  if (slash) raw.pop();
  const parts: string[] = [];
  for (const segment of raw) {
    const part = decodeSegment(segment);
    if (part === null || part === '' || /[/\0]/.test(part)) return unknown;
    parts.push(part);
  }
  const [folder, user, path, name] = parts;
  if (folder === undefined) return { kind: 'root' };
  if (folder === 'principals') {
    if (parts.length === 1) return { kind: 'principals' };
    return parts.length === 2 ? { kind: 'principal', user } : unknown;
  }
  const type = folder === FOLDER.calendar
    ? 'calendar'
    : folder === FOLDER.contacts
    ? 'contacts'
    : null;
  if (type === null) return unknown;
  if (parts.length === 1) return { kind: 'homes', type };
  if (parts.length === 2) return { kind: 'home', type, user };
  if (parts.length === 3) {
    return { kind: 'collection', type, user, path: collectionPath(path) };
  }
  if (parts.length === 4 && !slash) {
    return { kind: 'item', type, user, path: collectionPath(path), name };
  }
  return unknown;
}

/** The path of an `href` or `Destination`, `null` when it is not an http URL or a path. */
export function pathOfHref(value: string): string | null {
  const text = value.trim();
  if (!text.startsWith('/') && !/^https?:\/\//i.test(text)) return null;
  return URL.parse(text, 'http://localhost')?.pathname ?? null;
}

export const principalsHref = `${ROOT}principals/`;

export function principalHref(user: string): string {
  return `${principalsHref}${encodeURIComponent(user)}/`;
}

export function homesHref(type: CollectionType): string {
  return `${ROOT}${FOLDER[type]}/`;
}

export function homeHref(type: CollectionType, user: string): string {
  return `${homesHref(type)}${encodeURIComponent(user)}/`;
}

export function collectionHref(
  type: CollectionType,
  user: string,
  path: string,
): string {
  return `${homeHref(type, user)}${path}/`;
}

export function itemHref(
  type: CollectionType,
  user: string,
  path: string,
  name: string,
): string {
  return collectionHref(type, user, path) + encodeURIComponent(name);
}
