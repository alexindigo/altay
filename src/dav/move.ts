// MOVE of one item, as Apple apps and KDE do when an event goes to another calendar.
import type { Collection, Item, Result } from '#altay/contract/vault.ts';
import type { Dav } from './handler.ts';
import { bothConditions, destinationOf, overwriteOf } from './headers.ts';
import { DavError } from './http.ts';
import { requireFitting, writeCondition } from './items.ts';
import { methodNotAllowed } from './options.ts';
import { itemHref, parsePath } from './paths.ts';
import { findCollection, requireOwnUser } from './resources.ts';
import { dataCondition, needPrivileges, succeed } from './results.ts';

export async function move(dav: Dav): Promise<Response> {
  const { request, session, target: from } = dav;
  requireOwnUser(session, from);
  if (from.kind === 'unknown') throw new DavError(404);
  // Collections keep their place.
  if (from.kind === 'collection') throw new DavError(403);
  if (from.kind !== 'item') throw methodNotAllowed(from);
  const to = parsePath(destinationOf(request));
  const overwrite = overwriteOf(request.headers);
  if (to.kind !== 'item' || to.user !== from.user) throw new DavError(403);
  const source = await findCollection(session, from);
  if (source === null) throw new DavError(404);
  const fromHref = itemHref(from.type, from.user, from.path, from.name);
  const toHref = itemHref(to.type, to.user, to.path, to.name);
  if (fromHref === toHref) throw new DavError(403);
  const goal = await findCollection(session, to);
  if (goal === null) throw new DavError(409);
  if (source.access !== 'write') throw needPrivileges(fromHref, 'unbind');
  if (goal.access !== 'write') throw needPrivileges(toHref, 'bind');
  if (to.type !== from.type) {
    throw new DavError(403, dataCondition(to.type, 'supported'));
  }
  const condition = writeCondition(dav);
  const { item, result } = await moveWhatWasRead(source, from.name, (item) => {
    if (goal.path !== source.path) {
      requireFitting(dav.content, item, to.type, goal.props.components);
    }
    return session.move(
      { path: from.path, name: from.name },
      { path: to.path, name: to.name },
      bothConditions(condition, { match: [item.etag] }),
      overwrite,
    );
  });
  const { created, etag } = succeed(result, {
    ...to,
    href: toHref,
    privilege: 'bind',
  });
  dav.reads.moved(session.device, from, to, item.etag, etag);
  return new Response(null, {
    status: created ? 201 : 204,
    headers: created ? { location: toHref } : {},
  });
}

/**
 * `move` gets the version that it moves, and only that one. When another device has changed the item meanwhile, it is
 * read again: otherwise nobody would notice that this device has not seen the change.
 */
async function moveWhatWasRead(
  source: Collection,
  name: string,
  move: (item: Item) => Promise<Result>,
): Promise<{ item: Item; result: Result }> {
  let [item] = await source.get([name]);
  while (item) {
    const result = await move(item);
    if (result.kind !== 'precondition-failed') return { item, result };
    const [now] = await source.get([name]);
    if (now?.etag === item.etag) return { item, result };
    item = now;
  }
  throw new DavError(404);
}
