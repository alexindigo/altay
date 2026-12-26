// `calendar-multiget` (RFC 4791, 7.9) and `addressbook-multiget` (RFC 6352, 8.7).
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
import { DAV } from './names.ts';
import { parsePath, pathOfHref } from './paths.ts';
import { viewerOf } from './propfind.ts';
import type { Resource } from './resources.ts';
import { children, el, type Element, textOf } from './xml.ts';

type Scope = Extract<Resource, { kind: 'collection' | 'item' }>;

/** The item name that an `href` stands for, `null` when it is not in this collection. */
function nameIn(dav: Dav, scope: Scope, value: string): string | null {
  const path = pathOfHref(value);
  const place = path === null ? null : parsePath(path);
  if (
    place?.kind !== 'item' || place.type !== scope.collection.type ||
    place.path !== scope.collection.path || place.user !== dav.session.username
  ) return null;
  return scope.kind === 'item' && scope.item.name !== place.name
    ? null
    : place.name;
}

/** Each `href` comes back as the app wrote it, because apps encode names differently. */
export async function multiget(
  dav: Dav,
  scope: Scope,
  root: Element,
): Promise<Response> {
  const { collection } = scope;
  const request: PropRequest = readPropRequest(root) ??
    { kind: 'named', names: [el(DAV, 'getetag')] };
  const data = dataReader(collection.type, request, dav.content);
  const hrefs = [
    ...new Set(
      children(root, DAV, 'href').map((entry) => textOf(entry).trim()),
    ),
  ];
  if (hrefs.length === 0) throw new DavError(400);
  const names = hrefs.map((value) => nameIn(dav, scope, value));
  const known = [...new Set(names.filter((name) => name !== null))];
  const items = known.length === 0 ? [] : await collection.get(known);
  const byName = new Map(known.map((name, at) => [name, items[at]]));
  const viewer = viewerOf(dav);
  return multistatus(hrefs.map((value, at) => {
    const name = names[at];
    const item = name === null ? null : byName.get(name);
    return item
      ? resourceResponse(
        { kind: 'item', collection, item },
        request,
        viewer,
        data,
        value,
      )
      : statusResponse(value, 404);
  }));
}
