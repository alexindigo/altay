// Searching for people (RFC 3744, sections 9.4 and 9.5). Each user finds only themselves.
import type { Dav } from './handler.ts';
import { depthOf } from './headers.ts';
import { DavError, xmlResponse } from './http.ts';
import {
  multistatus,
  readPropRequest,
  resourceResponses,
} from './multistatus.ts';
import { CALDAV, CALSERVER, DAV } from './names.ts';
import { isLive, readProperty } from './properties.ts';
import { viewerOf } from './propfind.ts';
import type { Resource } from './resources.ts';
import {
  child,
  children,
  el,
  type Element,
  elements,
  textOf,
  withAttrs,
} from './xml.ts';

const SEARCHABLE: [ns: string, name: string, description: string][] = [
  [DAV, 'displayname', 'Name'],
  [CALDAV, 'calendar-user-address-set', 'Calendar address'],
  [CALSERVER, 'email-address-set', 'Mail address'],
];

export function searchPropertySet(): Response {
  return xmlResponse(
    200,
    el(
      DAV,
      'principal-search-property-set',
      ...SEARCHABLE.map(([ns, name, description]) =>
        el(
          DAV,
          'principal-search-property',
          el(DAV, 'prop', el(ns, name)),
          withAttrs(el(DAV, 'description', description), { 'xml:lang': 'en' }),
        )
      ),
    ),
  );
}

type Search = { props: Element[]; text: string };

function readSearches(root: Element): Search[] {
  return children(root, DAV, 'property-search').map((entry) => {
    const prop = child(entry, DAV, 'prop');
    const match = child(entry, DAV, 'match');
    if (prop === null || match === null) throw new DavError(400);
    return { props: elements(prop), text: textOf(match).trim().toLowerCase() };
  });
}

/** Search without case, for a part of the text. Other properties never match. */
export function matchesPrincipal(
  read: (entry: Element) => Element | null,
  searches: Search[],
  anyOf: boolean,
): boolean {
  const checks = searches.flatMap(({ props, text }) =>
    props.map((entry) => {
      const known = isLive(entry.ns, entry.name) &&
        SEARCHABLE.some(([ns, name]) => ns === entry.ns && name === entry.name);
      const value = known ? read(entry) : null;
      return value !== null && textOf(value).toLowerCase().includes(text);
    })
  );
  if (checks.length === 0) return false;
  return anyOf ? checks.includes(true) : !checks.includes(false);
}

/** The people are below `/dav/principals/`, or the app asks for that place. */
function covers(resource: Resource, root: Element): boolean {
  return resource.kind === 'root' || resource.kind === 'principals' ||
    child(root, DAV, 'apply-to-principal-collection-set') !== null;
}

export async function principalSearch(
  dav: Dav,
  resource: Resource,
  root: Element,
): Promise<Response> {
  if (depthOf(dav.request.headers, '0') !== '0') throw new DavError(400);
  const searches = readSearches(root);
  if (searches.length === 0) throw new DavError(400);
  const viewer = viewerOf(dav);
  const principal: Resource = { kind: 'principal' };
  const found = covers(resource, root) && matchesPrincipal(
    ({ ns, name }) => readProperty(principal, ns, name, viewer),
    searches,
    root.attrs.test === 'anyof',
  );
  return multistatus(
    found
      ? await resourceResponses(
        [principal],
        readPropRequest(root) ?? { kind: 'named', names: [] },
        viewer,
      )
      : [],
  );
}
