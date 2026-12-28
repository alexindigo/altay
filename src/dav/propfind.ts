// PROPFIND (RFC 4918, section 9.1).
import { recoversFromRefusedToken } from './apps.ts';
import type { Dav } from './handler.ts';
import { depthOf } from './headers.ts';
import { DavError, readXml } from './http.ts';
import {
  multistatus,
  readPropRequest,
  resourceResponses,
} from './multistatus.ts';
import { DAV } from './names.ts';
import type { Viewer } from './properties.ts';
import { hrefOf, resolve, type Resource, withMembers } from './resources.ts';
import { el, isNamed } from './xml.ts';

export async function propfind(dav: Dav): Promise<Response> {
  const body = await readXml(dav.request);
  if (body !== null && !isNamed(body, DAV, 'propfind')) throw new DavError(422);
  const request = readPropRequest(body);
  if (request === null) throw new DavError(422);
  const depth = depthOf(dav.request.headers, 'infinity');
  const resource = await resolve(dav.session, dav.target);
  if (depth === 'infinity' && hasMembers(resource)) {
    throw new DavError(403, el(DAV, 'propfind-finite-depth'));
  }
  const resources = depth === '0'
    ? [resource]
    : await withMembers(dav.session, resource);
  const viewer = viewerOf(dav);
  const response = multistatus(
    await resourceResponses(resources, request, viewer),
  );
  const own = hrefOf(resource, viewer.username);
  // RFC 4918, section 5.2: tell the name with the final slash.
  if (new URL(dav.request.url).pathname + '/' === own) {
    response.headers.set('content-location', own);
  }
  return response;
}

function hasMembers(resource: Resource): boolean {
  return !['item', 'principal', 'discovery'].includes(resource.kind);
}

export function viewerOf(dav: Dav): Viewer {
  return {
    username: dav.session.username,
    mayCreate: dav.mayCreate,
    usesTokens: recoversFromRefusedToken(dav.request.headers),
  };
}
