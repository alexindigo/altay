// PROPPATCH (RFC 4918, section 9.2).
import type { Dav } from './handler.ts';
import { DavError, readXml } from './http.ts';
import {
  outcomePropstats,
  planChange,
  readInstructions,
} from './instructions.ts';
import { requireNoTag } from './items.ts';
import { multistatus } from './multistatus.ts';
import { DAV } from './names.ts';
import { hrefOf, resolve } from './resources.ts';
import { needPrivileges, succeed } from './results.ts';
import { el, type Element, href, isNamed } from './xml.ts';

export async function proppatch(dav: Dav): Promise<Response> {
  const body = await readXml(dav.request);
  if (body === null) throw new DavError(400);
  if (!isNamed(body, DAV, 'propertyupdate')) throw new DavError(422);
  const instructions = readInstructions(body);
  if (instructions.length === 0) throw new DavError(422);
  const resource = await resolve(dav.session, dav.target);
  const own = hrefOf(resource, dav.session.username);
  if (resource.kind !== 'collection') {
    // Nothing can be stored on homes, principals and items.
    const { outcomes } = planChange(null, instructions, false);
    return answer(own, outcomePropstats(outcomes));
  }
  const { collection } = resource;
  if (collection.access !== 'write') {
    throw needPrivileges(own, 'write-properties');
  }
  requireNoTag(dav);
  const plan = planChange(collection.type, instructions, false);
  if (!plan.failed && Object.keys(plan.change).length > 0) {
    succeed(await collection.setProps(plan.change), {
      type: collection.type,
      user: dav.session.username,
      path: collection.path,
      name: null,
      href: own,
      privilege: 'write-properties',
    });
  }
  return answer(own, outcomePropstats(plan.outcomes));
}

function answer(own: string, parts: Element[]): Response {
  return multistatus([el(DAV, 'response', href(own), ...parts)]);
}
