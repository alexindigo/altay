// `sync-collection` (RFC 6578).
import type { Collection, Listed } from '#altay/contract/vault.ts';
import { recoversFromRefusedToken } from './apps.ts';
import type { Dav } from './handler.ts';
import { DavError } from './http.ts';
import {
  multistatus,
  type PropRequest,
  readPropRequest,
  resourceResponses,
  statusResponse,
} from './multistatus.ts';
import { DAV } from './names.ts';
import { itemHref } from './paths.ts';
import { viewerOf } from './propfind.ts';
import { readLimit } from './query.ts';
import { behind, listAll } from './resources.ts';
import { child, el, type Element, textOf } from './xml.ts';

type Difference = { token: string; changed: Listed[]; removed: string[] };

async function everything(collection: Collection): Promise<Difference> {
  const { token, items } = await listAll(collection);
  return { token, changed: items, removed: [] };
}

/** An empty token asks for everything. */
async function difference(
  dav: Dav,
  collection: Collection,
  token: string,
): Promise<Difference> {
  if (token === '') return await everything(collection);
  const changes = await collection.changes(token);
  if (changes.kind === 'behind') throw behind(changes.retryAfter);
  if (changes.kind === 'invalid-token') {
    // Perhaps a token of the other node, where the device may have read newer versions. After a restart it looks the same.
    dav.reads.forget(dav.session.device, collection.path);
    if (recoversFromRefusedToken(dav.request.headers)) {
      throw new DavError(403, el(DAV, 'valid-sync-token'));
    }
    // It has the token from before it was kept from them. Only an answer with a new one gets it going again. What was
    // deleted meanwhile is not named here. It goes with the next list, as soon as `getctag` is another one.
    return await everything(collection);
  }
  return changes;
}

/**
 * The `Depth` header is not looked at: Thunderbird sends 1, where the RFC asks for 0. Both
 * levels are the same, as there are no folders inside.
 */
export async function syncCollection(
  dav: Dav,
  collection: Collection,
  root: Element,
): Promise<Response> {
  const level = child(root, DAV, 'sync-level');
  if (level !== null && !['1', 'infinite'].includes(textOf(level).trim())) {
    throw new DavError(400);
  }
  const limit = readLimit(root, DAV);
  const request: PropRequest = readPropRequest(root) ??
    { kind: 'named', names: [el(DAV, 'getetag')] };
  const token = child(root, DAV, 'sync-token');
  const { token: next, changed, removed } = await difference(
    dav,
    collection,
    token === null ? '' : textOf(token).trim(),
  );
  // A part of the changes would need a token of its own (RFC 6578, section 3.7).
  if (limit !== null && changed.length + removed.length > limit) {
    throw new DavError(507, el(DAV, 'number-of-matches-within-limits'));
  }
  const { type, path } = collection;
  return multistatus([
    ...await resourceResponses(
      changed.map((item) => ({ kind: 'item', collection, item })),
      request,
      viewerOf(dav),
    ),
    ...removed.map((name) =>
      statusResponse(itemHref(type, dav.session.username, path, name), 404)
    ),
    el(DAV, 'sync-token', next),
  ]);
}
