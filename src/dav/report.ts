// REPORT (RFC 3253, section 3.6): finds the report that the body asks for.
import { expandProperty } from './expand-property.ts';
import type { Dav } from './handler.ts';
import { DavError, readXml } from './http.ts';
import { multiget } from './multiget.ts';
import { CALDAV, CARDDAV, DAV } from './names.ts';
import { principalSearch, searchPropertySet } from './principal-search.ts';
import { propertyKey } from './properties.ts';
import { query } from './query.ts';
import { resolve, type Resource } from './resources.ts';
import { syncCollection } from './sync.ts';
import { el, type Element } from './xml.ts';

function unsupported(): DavError {
  return new DavError(403, el(DAV, 'supported-report'));
}

type ReportRun = (
  dav: Dav,
  resource: Resource,
  root: Element,
) => Response | Promise<Response>;

function onItems(
  type: 'calendar' | 'contacts',
  run: typeof query | typeof multiget,
): ReportRun {
  return (dav, resource, root) => {
    if (
      resource.kind !== 'collection' && resource.kind !== 'item' ||
      resource.collection.type !== type
    ) throw unsupported();
    return run(dav, resource, root);
  };
}

const REPORTS = new Map<string, ReportRun>([
  [propertyKey(CALDAV, 'calendar-query'), onItems('calendar', query)],
  [propertyKey(CALDAV, 'calendar-multiget'), onItems('calendar', multiget)],
  [propertyKey(CARDDAV, 'addressbook-query'), onItems('contacts', query)],
  [propertyKey(CARDDAV, 'addressbook-multiget'), onItems('contacts', multiget)],
  [propertyKey(DAV, 'sync-collection'), (dav, resource, root) => {
    if (resource.kind !== 'collection') throw unsupported();
    return syncCollection(dav, resource.collection, root);
  }],
  [propertyKey(DAV, 'expand-property'), expandProperty],
  [propertyKey(DAV, 'principal-search-property-set'), searchPropertySet],
  [propertyKey(DAV, 'principal-property-search'), principalSearch],
]);

export async function report(dav: Dav): Promise<Response> {
  const root = await readXml(dav.request);
  if (root === null) throw new DavError(400);
  const resource = await resolve(dav.session, dav.target);
  const run = REPORTS.get(propertyKey(root.ns, root.name));
  if (run === undefined) throw unsupported();
  return await run(dav, resource, root);
}
