// `multistatus` answers (RFC 4918, section 13).
import { statusElement, xmlResponse } from './http.ts';
import { CALDAV, CARDDAV, DAV } from './names.ts';
import {
  listProperties,
  needsBody,
  propertyKey,
  readProperty,
  type Viewer,
} from './properties.ts';
import { hrefOf, loadItems, type Resource } from './resources.ts';
import { child, el, type Element, elements, href } from './xml.ts';

/** What the app wants to know about each resource. */
export type PropRequest =
  | { kind: 'named'; names: Element[] }
  | { kind: 'all'; include: Element[] }
  | { kind: 'names' };

/** Gives `calendar-data` or `address-data`, which are not properties (RFC 4791, 9.6). */
export type DataReader = (
  request: Element,
  resource: Resource,
) => Element | null;

/** `parent` is `propfind` or a report with the same content. */
export function readPropRequest(parent: Element | null): PropRequest | null {
  if (parent === null) return { kind: 'all', include: [] };
  const prop = child(parent, DAV, 'prop');
  if (prop !== null) return { kind: 'named', names: unique(elements(prop)) };
  if (child(parent, DAV, 'allprop') !== null) {
    const include = child(parent, DAV, 'include');
    return {
      kind: 'all',
      include: include === null ? [] : unique(elements(include)),
    };
  }
  return child(parent, DAV, 'propname') !== null ? { kind: 'names' } : null;
}

function unique(names: Element[]): Element[] {
  return [
    ...new Map(names.map((entry) => [propertyKey(entry.ns, entry.name), entry]))
      .values(),
  ];
}

export function isData(entry: Element): boolean {
  return entry.ns === CALDAV && entry.name === 'calendar-data' ||
    entry.ns === CARDDAV && entry.name === 'address-data';
}

export function wantsBody(request: PropRequest, withData: boolean): boolean {
  if (request.kind !== 'named') return true;
  return request.names.some((entry) =>
    needsBody(entry.ns, entry.name) || withData && isData(entry)
  );
}

export function propstat(
  status: number,
  props: Element[],
  condition?: Element,
): Element {
  return el(
    DAV,
    'propstat',
    el(DAV, 'prop', ...props),
    statusElement(status),
    ...(condition === undefined ? [] : [el(DAV, 'error', condition)]),
  );
}

/** Found properties with 200, the others with 404. Never an empty `propstat`. */
export function propstats(
  resource: Resource,
  request: PropRequest,
  viewer: Viewer,
  data?: DataReader,
): Element[] {
  const found: Element[] = [];
  const missing: Element[] = [];
  if (request.kind === 'names') {
    found.push(
      ...listProperties(resource, viewer, false)
        .map(({ ns, name }) => el(ns, name)),
    );
  } else {
    if (request.kind === 'all') {
      found.push(...listProperties(resource, viewer, true));
    }
    const names = request.kind === 'all' ? request.include : request.names;
    for (const entry of names) {
      if (
        found.some(({ ns, name }) => ns === entry.ns && name === entry.name)
      ) continue;
      const value = isData(entry)
        ? data?.(entry, resource) ?? null
        : readProperty(resource, entry.ns, entry.name, viewer);
      if (value === null) missing.push(el(entry.ns, entry.name));
      else found.push(value);
    }
  }
  return [
    ...(found.length > 0 ? [propstat(200, found)] : []),
    ...(missing.length > 0 ? [propstat(404, missing)] : []),
  ];
}

export function resourceResponse(
  resource: Resource,
  request: PropRequest,
  viewer: Viewer,
  data?: DataReader,
  requestedHref?: string,
): Element {
  const parts = propstats(resource, request, viewer, data);
  return el(
    DAV,
    'response',
    href(requestedHref ?? hrefOf(resource, viewer.username)),
    ...(parts.length > 0 ? parts : [statusElement(200)]),
  );
}

export function statusResponse(
  path: string,
  status: number,
  condition?: Element,
): Element {
  return el(
    DAV,
    'response',
    href(path),
    statusElement(status),
    ...(condition === undefined ? [] : [el(DAV, 'error', condition)]),
  );
}

/** One `response` per resource. Loads item content only if it is asked for. */
export async function resourceResponses(
  resources: Resource[],
  request: PropRequest,
  viewer: Viewer,
  data?: DataReader,
): Promise<Element[]> {
  const complete = wantsBody(request, data !== undefined)
    ? await loadItems(resources)
    : resources;
  return complete.map((entry) =>
    resourceResponse(entry, request, viewer, data)
  );
}

export function multistatus(parts: Element[]): Response {
  return xmlResponse(207, el(DAV, 'multistatus', ...parts));
}
