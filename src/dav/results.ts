// Refusals of the store as HTTP answers.
import type { CollectionType } from '#altay/contract/revision.ts';
import type { Result } from '#altay/contract/vault.ts';
import { DavError } from './http.ts';
import { ALTAY, CALDAV, CARDDAV, DAV } from './names.ts';
import { itemHref } from './paths.ts';
import { el, type Element, href } from './xml.ts';

export type Place = {
  type: CollectionType;
  user: string;
  path: string;
  /** Null for a collection. */
  name: string | null;
  /** The URL of the request, or the destination of a move. */
  href: string;
  /** What the app would have needed, for `read-only`. */
  privilege: 'write-content' | 'bind' | 'unbind' | 'write-properties';
};

export type Success = Extract<Result, { kind: 'ok' }>;

export function namespaceOf(type: CollectionType): string {
  return type === 'calendar' ? CALDAV : CARDDAV;
}

/** The names differ: `valid-calendar-data` and `valid-address-data`, for example. */
export function dataCondition(
  type: CollectionType,
  prefix: 'valid' | 'supported',
): Element {
  return el(
    namespaceOf(type),
    `${prefix}-${type === 'calendar' ? 'calendar' : 'address'}-data`,
  );
}

/** RFC 3744, section 7.1.1. DAVx5 goes on with a read-only calendar only if it sees this. */
export function needPrivileges(
  path: string,
  privilege: Place['privilege'],
): DavError {
  return new DavError(
    403,
    el(
      DAV,
      'need-privileges',
      el(
        DAV,
        'resource',
        href(path),
        el(DAV, 'privilege', el(DAV, privilege)),
      ),
    ),
  );
}

export function tooLarge(type: CollectionType): DavError {
  return new DavError(403, el(namespaceOf(type), 'max-resource-size'));
}

export function uidConflict(type: CollectionType, other: string): DavError {
  return new DavError(
    409,
    el(namespaceOf(type), 'no-uid-conflict', href(other)),
  );
}

/** Returns the result if it is a success and throws the matching answer otherwise. */
export function succeed(result: Result, place: Place): Success {
  switch (result.kind) {
    case 'ok':
      return result;
    case 'precondition-failed':
    case 'exists':
      throw new DavError(412);
    case 'not-found':
      throw new DavError(404);
    case 'read-only':
      throw needPrivileges(place.href, place.privilege);
    case 'needs-home':
      throw new DavError(403, el(ALTAY, 'needs-home'));
    case 'too-large':
      throw tooLarge(place.type);
    case 'storage-full':
      throw new DavError(507);
    case 'invalid-data':
      throw new DavError(403, dataCondition(place.type, 'valid'));
    case 'uid-conflict':
      throw uidConflict(
        place.type,
        itemHref(place.type, place.user, place.path, result.name),
      );
    case 'uid-changed':
      throw uidConflict(place.type, place.href);
  }
}
