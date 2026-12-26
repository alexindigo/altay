// GET, HEAD, PUT and DELETE.
import type { CollectionType } from '#altay/contract/revision.ts';
import {
  type Condition,
  MAX_ITEM_BYTES,
  type NewItem,
} from '#altay/contract/vault.ts';
import type { Content } from '#altay/contract/content.ts';
import { methodNotAllowed } from './options.ts';
import type { Dav } from './handler.ts';
import { conditionOf, parseMediaType } from './headers.ts';
import { DavError, readBody } from './http.ts';
import { checkIf } from './if-header.ts';
import { CALDAV } from './names.ts';
import { collectionHref, itemHref, type Target } from './paths.ts';
import { CONTENT_TYPE } from './properties.ts';
import { findCollection, requireOwnUser, resolve } from './resources.ts';
import { dataCondition, needPrivileges, succeed, tooLarge } from './results.ts';
import { el } from './xml.ts';

type ItemTarget = Extract<Target, { kind: 'item' }>;

function hrefOfItem(target: ItemTarget): string {
  return itemHref(target.type, target.user, target.path, target.name);
}

/** The conditions of the request, from `If-Match`, `If-None-Match` and `If`. */
export async function writeCondition(dav: Dav): Promise<Condition> {
  const own = conditionOf(dav.request.headers);
  const extra = await checkIf(dav.session, dav.request.headers, dav.target);
  return { ...extra, ...own };
}

export async function get(dav: Dav): Promise<Response> {
  const resource = await resolve(dav.session, dav.target);
  if (resource.kind !== 'item') throw methodNotAllowed(dav.target);
  const { item, collection } = resource;
  const { match, noneMatch } = conditionOf(dav.request.headers);
  if (Array.isArray(match) && !match.includes(item.etag)) {
    throw new DavError(412);
  }
  const headers = new Headers({
    etag: item.etag,
    // Compression on the way would turn the strong ETag into a weak one.
    'cache-control': 'private, no-cache, no-transform',
  });
  if (noneMatch === '*' || noneMatch?.includes(item.etag)) {
    return new Response(null, { status: 304, headers });
  }
  const body = new TextEncoder().encode(item.body);
  headers.set('content-type', CONTENT_TYPE[collection.type]);
  headers.set('content-length', String(body.byteLength));
  headers.set('x-content-type-options', 'nosniff');
  return new Response(dav.request.method === 'HEAD' ? null : body, { headers });
}

const MEDIA_TYPES: Record<CollectionType, string[]> = {
  calendar: ['text/calendar'],
  contacts: ['text/vcard', 'text/x-vcard', 'text/directory'],
};

/** The text exactly as sent, with the media type under which it is served later. */
export async function readItem(
  request: Request,
  type: CollectionType,
): Promise<NewItem> {
  const bytes = await readBody(request, MAX_ITEM_BYTES);
  if (bytes === null) throw tooLarge(type);
  const header = request.headers.get('content-type');
  if (header !== null) {
    const media = parseMediaType(header);
    if (
      !MEDIA_TYPES[type].includes(media.type) ||
      !['utf-8', 'utf8', 'us-ascii', null].includes(media.charset)
    ) throw new DavError(403, dataCondition(type, 'supported'));
  }
  try {
    const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(bytes);
    return { contentType: CONTENT_TYPE[type], body };
  } catch {
    throw new DavError(403, dataCondition(type, 'valid'));
  }
}

/** Throws unless the collection takes this kind of content. */
export function requireFitting(
  content: Content,
  item: NewItem,
  type: CollectionType,
  components: string[],
): void {
  const found = content.inspect(item.contentType, item.body);
  if (found.kind === 'invalid') {
    throw new DavError(403, dataCondition(type, 'valid'));
  }
  if (found.type !== type) {
    throw new DavError(403, dataCondition(type, 'supported'));
  }
  if (type === 'calendar' && !components.includes(found.component)) {
    throw new DavError(403, el(CALDAV, 'supported-calendar-component'));
  }
}

export async function put(dav: Dav): Promise<Response> {
  const { target, request, session } = dav;
  requireOwnUser(session, target);
  if (target.kind !== 'item') throw methodNotAllowed(target);
  // A changed part of an item cannot be stored (RFC 9110, section 14.5).
  if (request.headers.has('content-range')) throw new DavError(400);
  const collection = await findCollection(session, target);
  if (collection === null) throw new DavError(409);
  const href = hrefOfItem(target);
  if (collection.access !== 'write') {
    throw needPrivileges(href, 'write-content');
  }
  const item = await readItem(request, target.type);
  requireFitting(
    dav.content,
    item,
    target.type,
    collection.props.components,
  );
  const condition = await writeCondition(dav);
  const result = await collection.put(target.name, item, condition);
  if (result.kind === 'not-found') throw new DavError(409);
  const { created, etag } = succeed(result, {
    ...target,
    href,
    privilege: 'write-content',
  });
  return new Response(null, {
    status: created ? 201 : 204,
    headers: etag === null ? {} : { etag },
  });
}

export async function remove(dav: Dav): Promise<Response> {
  const { target, session } = dav;
  requireOwnUser(session, target);
  if (target.kind === 'unknown') throw new DavError(404);
  if (target.kind !== 'item' && target.kind !== 'collection') {
    throw new DavError(403);
  }
  const collection = await findCollection(session, target);
  if (collection === null) throw new DavError(404);
  const condition = await writeCondition(dav);
  if (target.kind === 'item') {
    const result = await collection.remove(target.name, condition);
    succeed(result, {
      ...target,
      href: hrefOfItem(target),
      privilege: 'unbind',
    });
  } else {
    // A collection has no ETag.
    if (Array.isArray(condition.match) || condition.noneMatch === '*') {
      throw new DavError(412);
    }
    succeed(await session.removeCollection(target.path), {
      ...target,
      name: null,
      href: collectionHref(target.type, target.user, target.path),
      privilege: 'unbind',
    });
  }
  return new Response(null, { status: 204 });
}
