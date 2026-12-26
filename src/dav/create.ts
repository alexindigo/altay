// MKCALENDAR (RFC 4791, section 5.3.1) and extended MKCOL (RFC 5689).
import type { CollectionType, Props } from '#altay/contract/revision.ts';
import type { Dav } from './handler.ts';
import { conditionOf } from './headers.ts';
import { DavError, readXml, xmlResponse } from './http.ts';
import {
  type Instruction,
  type Outcome,
  outcomePropstats,
  planChange,
  readInstructions,
} from './instructions.ts';
import { multistatus } from './multistatus.ts';
import { CALDAV, CARDDAV, DAV } from './names.ts';
import { methodNotAllowed } from './options.ts';
import { collectionHref, isCollectionPath, type Target } from './paths.ts';
import { findCollection, requireOwnUser } from './resources.ts';
import { namespaceOf, succeed } from './results.ts';
import { el, type Element, elements, href, isNamed } from './xml.ts';

type CollectionTarget = Extract<Target, { kind: 'collection' }>;

/** An app that names no components gets all of them (RFC 4791, section 5.2.3). */
const ALL_COMPONENTS = ['VEVENT', 'VTODO', 'VJOURNAL'];

function locationCondition(type: CollectionType): Element {
  return el(
    namespaceOf(type),
    type === 'calendar'
      ? 'calendar-collection-location-ok'
      : 'addressbook-collection-location-ok',
  );
}

/**
 * The type asked for, apart from `collection`. `null` when the app named none, and the last one if it
 * named several.
 * For example `calendar`, `addressbook`, or `subscribed` for a subscription of macOS.
 */
export function requestedType(
  instructions: Instruction[],
): CollectionType | 'other' | null {
  const last = instructions.findLast(({ set, prop }) =>
    set && isNamed(prop, DAV, 'resourcetype')
  );
  if (last === undefined) return null;
  const types = elements(last.prop)
    .filter((entry) => !isNamed(entry, DAV, 'collection'));
  if (types.length === 0) return null;
  if (types.length > 1) return 'other';
  if (isNamed(types[0], CALDAV, 'calendar')) return 'calendar';
  return isNamed(types[0], CARDDAV, 'addressbook') ? 'contacts' : 'other';
}

/** Throws unless a new collection can be made at this URL. */
async function requireFreePlace(
  dav: Dav,
  exists: () => DavError,
  type: CollectionType,
): Promise<CollectionTarget> {
  const { session, target } = dav;
  requireOwnUser(session, target);
  // Nothing is here yet, so nothing can match.
  if (conditionOf(dav.request.headers).match) throw new DavError(412);
  if (target.kind === 'unknown') {
    throw new DavError(403, locationCondition(type));
  }
  if (target.kind === 'item') {
    const parent = await findCollection(session, target);
    throw parent === null
      ? new DavError(409)
      : new DavError(403, locationCondition(type));
  }
  if (target.kind !== 'collection') throw exists();
  if (target.type !== type || !isCollectionPath(target.path)) {
    throw new DavError(403, locationCondition(type));
  }
  if (await findCollection(session, target) !== null) throw exists();
  return target;
}

async function create(
  dav: Dav,
  target: CollectionTarget,
  change: Partial<Props>,
): Promise<Response> {
  const result = await dav.session.create(target.type, target.path, {
    displayName: target.path,
    color: null,
    order: null,
    description: null,
    timezone: null,
    components: target.type === 'calendar' ? ALL_COMPONENTS : [],
    ...change,
  });
  // The name is taken by a collection of the other type, at another URL.
  if (result.kind === 'exists') {
    throw new DavError(403, locationCondition(target.type));
  }
  succeed(result, {
    ...target,
    name: null,
    href: collectionHref(target.type, target.user, target.path),
    privilege: 'bind',
  });
  return new Response(null, {
    status: 201,
    headers: { 'cache-control': 'no-cache' },
  });
}

export async function mkcalendar(dav: Dav): Promise<Response> {
  const body = await readXml(dav.request);
  if (body !== null && !isNamed(body, CALDAV, 'mkcalendar')) {
    throw new DavError(415);
  }
  const instructions = body === null ? [] : readInstructions(body);
  const exists = () => new DavError(403, el(DAV, 'resource-must-be-null'));
  const target = await requireFreePlace(dav, exists, 'calendar');
  if (![null, 'calendar'].includes(requestedType(instructions))) {
    throw new DavError(403, el(DAV, 'valid-resourcetype'));
  }
  const plan = planChange('calendar', instructions, true);
  if (plan.failed) {
    const own = collectionHref(target.type, target.user, target.path);
    const response = multistatus([
      el(DAV, 'response', href(own), ...outcomePropstats(plan.outcomes)),
    ]);
    response.headers.set('cache-control', 'no-cache');
    return response;
  }
  return await create(dav, target, plan.change);
}

export async function mkcol(dav: Dav): Promise<Response> {
  const body = await readXml(dav.request);
  if (body !== null && !isNamed(body, DAV, 'mkcol')) throw new DavError(415);
  const instructions = body === null ? [] : readInstructions(body);
  const type = requestedType(instructions);
  const exists = () => methodNotAllowed(dav.target);
  // Plain folders have no use here.
  if (type === null) throw new DavError(403, el(DAV, 'valid-resourcetype'));
  if (type === 'other') return refuseType(instructions);
  const target = await requireFreePlace(dav, exists, type);
  const plan = planChange(type, instructions, true);
  if (plan.failed) {
    return refuseMkcol(plan.outcomes);
  }
  return await create(dav, target, plan.change);
}

/** RFC 5689, section 3.5. */
function refuseType(instructions: Instruction[]): Response {
  return refuseMkcol(
    instructions.map(({ prop }) =>
      isNamed(prop, DAV, 'resourcetype')
        ? {
          prop: el(prop.ns, prop.name),
          status: 403,
          condition: el(DAV, 'valid-resourcetype'),
        }
        : { prop: el(prop.ns, prop.name), status: 424 }
    ),
  );
}

function refuseMkcol(outcomes: Outcome[]): Response {
  return xmlResponse(
    403,
    el(DAV, 'mkcol-response', ...outcomePropstats(outcomes)),
    { 'cache-control': 'no-cache' },
  );
}
