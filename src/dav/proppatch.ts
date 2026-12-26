// PROPPATCH (RFC 4918, section 9.2).
import type { Dav } from './handler.ts';
import { DavError, readXml } from './http.ts';
import { checkIf } from './if-header.ts';
import {
  type Instruction,
  type Outcome,
  outcomePropstats,
  planChange,
  readInstructions,
} from './instructions.ts';
import { multistatus } from './multistatus.ts';
import { DAV } from './names.ts';
import { isLive } from './properties.ts';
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
  await checkIf(dav.session, dav.request.headers, dav.target);
  if (resource.kind !== 'collection') {
    return answer(own, outcomePropstats(refuseAll(instructions)));
  }
  const { collection } = resource;
  if (collection.access !== 'write') {
    throw needPrivileges(own, 'write-properties');
  }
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

/** Nothing can be stored on homes, principals and items. */
function refuseAll(instructions: Instruction[]): Outcome[] {
  return instructions.map(({ prop }) => ({
    prop: el(prop.ns, prop.name),
    status: 403,
    ...(isLive(prop.ns, prop.name)
      ? { condition: el(DAV, 'cannot-modify-protected-property') }
      : {}),
  }));
}

function answer(own: string, parts: Element[]): Response {
  return multistatus([el(DAV, 'response', href(own), ...parts)]);
}
