// `calendar-query` (RFC 4791, 7.8) and `addressbook-query` (RFC 6352, 8.6).
import type { Item } from '#altay/contract/vault.ts';
import { readCalendarFilter, readContactFilter } from './filters.ts';
import type { Dav } from './handler.ts';
import { DavError } from './http.ts';
import { dataReader } from './item-data.ts';
import {
  multistatus,
  type PropRequest,
  readPropRequest,
  resourceResponse,
  statusResponse,
} from './multistatus.ts';
import { CALDAV, CARDDAV, DAV } from './names.ts';
import { viewerOf } from './propfind.ts';
import { behind, hrefOf, type Resource } from './resources.ts';
import { dataCondition } from './results.ts';
import { isTimezone } from './timezone.ts';
import { child, el, type Element, textOf } from './xml.ts';

type Scope = Extract<Resource, { kind: 'collection' | 'item' }>;

/**
 * The `Depth` header is not looked at: with 0 a calendar would have no items by RFC 4791, section 7.8,
 * but GNOME sends that when it wants all of them.
 */
async function* itemsIn(scope: Scope): AsyncGenerator<Item> {
  if (scope.kind === 'collection') {
    const all = await scope.collection.all();
    if ('kind' in all) throw behind(all.retryAfter);
    yield* all;
    return;
  }
  const [item] = await scope.collection.get([scope.item.name]);
  if (item) yield item;
}

function timezoneOf(query: Element, stored: string | null): string | null {
  const given = child(query, CALDAV, 'timezone');
  if (given === null) return stored;
  const text = textOf(given);
  if (!isTimezone(text)) {
    throw new DavError(403, dataCondition('calendar', 'valid'));
  }
  return text;
}

/** `null` when there is no limit. Any number is allowed, also 0 (RFC 6352, section 10.6.1). */
export function readLimit(parent: Element, ns: string): number | null {
  const limit = child(parent, ns, 'limit');
  const count = limit === null ? null : child(limit, ns, 'nresults');
  if (count === null) return null;
  const text = textOf(count).trim();
  if (!/^\d+$/.test(text)) throw new DavError(400);
  return Number(text);
}

function matcher(
  dav: Dav,
  scope: Scope,
  query: Element,
): (body: string) => boolean {
  if (scope.collection.type === 'calendar') {
    const filter = readCalendarFilter(query);
    const timezone = timezoneOf(query, scope.collection.props.timezone);
    return (body) => dav.content.matchesCalendar(body, filter, timezone);
  }
  const filter = readContactFilter(query);
  return (body) => dav.content.matchesContact(body, filter);
}

export async function query(
  dav: Dav,
  scope: Scope,
  root: Element,
): Promise<Response> {
  const { collection } = scope;
  const request: PropRequest = readPropRequest(root) ??
    { kind: 'named', names: [el(DAV, 'getetag')] };
  const data = dataReader(dav, collection.type, request);
  const matches = matcher(dav, scope, root);
  const limit = collection.type === 'contacts'
    ? readLimit(root, CARDDAV)
    : null;
  const viewer = viewerOf(dav);
  const parts: Element[] = [];
  let more = false;
  for await (const item of itemsIn(scope)) {
    if (!matches(item.body)) continue;
    if (parts.length === limit) {
      more = true;
      break;
    }
    parts.push(
      resourceResponse(
        { kind: 'item', collection, item },
        request,
        viewer,
        data,
      ),
    );
  }
  if (more) {
    parts.unshift(statusResponse(
      hrefOf(scope, viewer.username),
      507,
      el(DAV, 'number-of-matches-within-limits'),
    ));
  }
  return multistatus(parts);
}
