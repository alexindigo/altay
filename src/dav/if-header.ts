// The `If` header (RFC 4918, section 10.4), with sync tokens (RFC 6578, section 5).
import type { Condition, Session } from '#altay/contract/vault.ts';
import { bothConditions, OPAQUE_TAG } from './headers.ts';
import { DavError } from './http.ts';
import { parsePath, pathOfHref, type Target } from './paths.ts';
import { resolve, type Resource } from './resources.ts';

type Check = { not: boolean; kind: 'token' | 'etag'; value: string };
type List = { path: string | null; checks: Check[] };

/** `null` when the syntax is wrong. `path: null` means the URL of the request. */
export function parseIf(text: string): List[] | null {
  const lists: List[] = [];
  let path: string | null = null;
  let tagged: boolean | null = null;
  let rest = text.trim();
  while (rest !== '') {
    const tag = /^<([^<>\s]+)>\s*(?=\()/.exec(rest);
    if (tag !== null) {
      if (tagged === false) return null;
      tagged = true;
      path = pathOfHref(tag[1]);
      if (path === null) return null;
      rest = rest.slice(tag[0].length);
    } else tagged ??= false;
    const list = /^\(((?:[^()"<>]|"[^"]*"|<[^<>]*>)*)\)\s*/.exec(rest);
    const checks = list === null ? null : parseChecks(list[1]);
    if (list === null || checks === null) return null;
    lists.push({ path, checks });
    rest = rest.slice(list[0].length);
  }
  return lists.length > 0 ? lists : null;
}

function parseChecks(text: string): Check[] | null {
  const checks: Check[] = [];
  const pattern = new RegExp(
    `\\s*(Not\\b\\s*)?(?:<([^<>\\s]+)>|\\[(?:W/)?(${OPAQUE_TAG})\\])\\s*`,
    'iy',
  );
  while (pattern.lastIndex < text.length) {
    const match = pattern.exec(text);
    if (match === null) return null;
    checks.push({
      not: match[1] !== undefined,
      kind: match[2] !== undefined ? 'token' : 'etag',
      value: match[2] ?? match[3],
    });
  }
  return checks.length > 0 ? checks : null;
}

function stateOf(
  resource: Resource | null,
  kind: Check['kind'],
): string | null {
  if (kind === 'token') {
    return resource?.kind === 'collection' ? resource.token : null;
  }
  return resource?.kind === 'item' ? resource.item.etag : null;
}

function isSame(a: Target, b: Target): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function isParent(a: Target, b: Target): boolean {
  return a.kind === 'collection' && b.kind === 'item' && a.type === b.type &&
    a.user === b.user && a.path === b.path;
}

/**
 * Evaluates the header and throws 412 if no list holds. What the first list that holds says
 * about the target and its collection comes back as a condition, so that the store checks it again
 * in the transaction of the write.
 */
export async function checkIf(
  session: Session,
  headers: Headers,
  target: Target,
): Promise<Condition> {
  const text = headers.get('if');
  if (text === null) return {};
  const lists = parseIf(text);
  if (lists === null) throw new DavError(400);
  const known = new Map<string, Resource | null>();
  const lookup = async (place: Target): Promise<Resource | null> => {
    const key = JSON.stringify(place);
    if (!known.has(key)) known.set(key, await find(session, place));
    return known.get(key) ?? null;
  };
  for (const { path, checks } of lists) {
    const place = path === null ? target : parsePath(path);
    const resource = await lookup(place);
    if (
      !checks.every(({ not, kind, value }) =>
        (stateOf(resource, kind) === value) !== not
      )
    ) continue;
    return conditionFrom(checks, place, target);
  }
  throw new DavError(412);
}

function conditionFrom(
  checks: Check[],
  place: Target,
  target: Target,
): Condition {
  return checks
    .map(({ not, kind, value }): Condition => {
      if (kind === 'etag' && isSame(place, target)) {
        return not ? { noneMatch: [value] } : { match: [value] };
      }
      return kind === 'token' && !not && isParent(place, target)
        ? { token: value }
        : {};
    })
    .reduce(bothConditions, {});
}

async function find(session: Session, place: Target): Promise<Resource | null> {
  try {
    return await resolve(session, place);
  } catch (error) {
    if (error instanceof DavError && error.status === 404) return null;
    throw error;
  }
}
