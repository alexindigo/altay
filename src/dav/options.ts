// OPTIONS, and which methods a URL takes.
import type { Dav } from './handler.ts';
import { DavError } from './http.ts';
import type { Target } from './paths.ts';
import { requireOwnUser } from './resources.ts';

const FIXED = ['OPTIONS', 'PROPFIND', 'PROPPATCH', 'REPORT'];

export function methodsOf(target: Target): string[] {
  switch (target.kind) {
    case 'item':
      return [...FIXED, 'GET', 'HEAD', 'PUT', 'DELETE', 'MOVE'];
    case 'collection':
      return [...FIXED, 'DELETE', 'MKCALENDAR', 'MKCOL'];
    default:
      return FIXED;
  }
}

export function methodNotAllowed(target: Target): DavError {
  return new DavError(405, null, { allow: methodsOf(target).join(', ') });
}

export function options(dav: Dav): Response {
  if (dav.target.kind === 'unknown') throw new DavError(404);
  requireOwnUser(dav.session, dav.target);
  return new Response(null, {
    headers: {
      allow: methodsOf(dav.target).join(', '),
      'content-length': '0',
    },
  });
}
