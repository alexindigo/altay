// `expand-property` (RFC 3253, section 3.8).
import type { Dav } from './handler.ts';
import { DavError } from './http.ts';
import { multistatus, propstat, statusResponse } from './multistatus.ts';
import { DAV } from './names.ts';
import { parsePath, pathOfHref } from './paths.ts';
import { readProperty } from './properties.ts';
import { viewerOf } from './propfind.ts';
import { hrefOf, loadItems, resolve, type Resource } from './resources.ts';
import { children, el, type Element, href, isNamed, textOf } from './xml.ts';

const MAX_LEVELS = 4;
const MAX_RESPONSES = 1000;

type Budget = { left: number };

export async function expandProperty(
  dav: Dav,
  resource: Resource,
  root: Element,
): Promise<Response> {
  return multistatus([
    await describe(dav, resource, root, MAX_LEVELS, { left: MAX_RESPONSES }),
  ]);
}

async function describe(
  dav: Dav,
  resource: Resource,
  wanted: Element,
  levels: number,
  budget: Budget,
): Promise<Element> {
  if (budget.left-- <= 0) {
    throw new DavError(403, el(DAV, 'number-of-matches-within-limits'));
  }
  const viewer = viewerOf(dav);
  const [complete] = await loadItems([resource]);
  const found: Element[] = [];
  const missing: Element[] = [];
  for (const entry of children(wanted, DAV, 'property')) {
    const ns = entry.attrs.namespace ?? DAV;
    const name = entry.attrs.name;
    if (!name || !/^[A-Za-z_][\w.-]*$/.test(name)) throw new DavError(400);
    const value = complete && readProperty(complete, ns, name, viewer);
    if (!value) missing.push(el(ns, name));
    else if (children(entry, DAV, 'property').length === 0) found.push(value);
    else found.push(await expand(dav, value, entry, levels - 1, budget));
  }
  return el(
    DAV,
    'response',
    href(hrefOf(resource, viewer.username)),
    ...(found.length > 0 || missing.length === 0 ? [propstat(200, found)] : []),
    ...(missing.length > 0 ? [propstat(404, missing)] : []),
  );
}

/** Puts a `response` in the place of each `href`. */
async function expand(
  dav: Dav,
  value: Element,
  wanted: Element,
  levels: number,
  budget: Budget,
): Promise<Element> {
  if (levels <= 0) throw new DavError(400);
  const parts: (Element | string)[] = [];
  for (const part of value.children) {
    if (typeof part === 'string' || !isNamed(part, DAV, 'href')) {
      parts.push(part);
      continue;
    }
    const path = pathOfHref(textOf(part));
    // An address such as `mailto:` is not a resource here.
    if (path === null) {
      parts.push(part);
      continue;
    }
    const resource = await find(dav, path);
    parts.push(
      resource === null
        ? statusResponse(textOf(part), 404)
        : await describe(dav, resource, wanted, levels, budget),
    );
  }
  return { ...value, children: parts };
}

async function find(dav: Dav, path: string): Promise<Resource | null> {
  try {
    return await resolve(dav.session, parsePath(path));
  } catch (error) {
    if (error instanceof DavError && error.status === 404) return null;
    throw error;
  }
}
