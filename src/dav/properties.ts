// Live properties. All others are answered with 404.
import type { CollectionType } from '#altay/contract/revision.ts';
import { MAX_ITEM_BYTES } from '#altay/contract/vault.ts';
import { APPLE, CALDAV, CALSERVER, CARDDAV, DAV } from './names.ts';
import { homeHref, principalHref, principalsHref } from './paths.ts';
import type { Resource } from './resources.ts';
import { el, type Element, href, withAttrs } from './xml.ts';

export type Viewer = {
  username: string;
  mayCreate: boolean;
  /** Whether the app may hear of sync tokens. See `apps.ts`. */
  usesTokens: boolean;
};

type Value = (Element | string)[] | null;

type Property = {
  ns: string;
  name: string;
  /** Part of `allprop`. Extensions of RFC 4918 ask to be left out. */
  common?: true;
  needsBody?: true;
  value(resource: Resource, viewer: Viewer): Value;
};

export const CONTENT_TYPE: Record<CollectionType, string> = {
  calendar: 'text/calendar; charset=utf-8',
  contacts: 'text/vcard; charset=utf-8',
};

export const COLLATIONS = [
  'i;ascii-casemap',
  'i;octet',
  'i;unicode-casemap',
];

function ofCollection(
  type: CollectionType | null,
  value: (
    resource: Extract<Resource, { kind: 'collection' }>,
    viewer: Viewer,
  ) => Value,
): Property['value'] {
  return (resource, viewer) =>
    resource.kind === 'collection' &&
      (type === null || resource.collection.type === type)
      ? value(resource, viewer)
      : null;
}

function text(value: string | number | null): Value {
  return value === null ? null : [String(value)];
}

function resourceType(resource: Resource): Element[] {
  const collection = el(DAV, 'collection');
  switch (resource.kind) {
    case 'item':
      return [];
    case 'principal':
      return [collection, el(DAV, 'principal')];
    case 'collection':
      return [
        collection,
        resource.collection.type === 'calendar'
          ? el(CALDAV, 'calendar')
          : el(CARDDAV, 'addressbook'),
      ];
    default:
      return [collection];
  }
}

function displayName(resource: Resource, viewer: Viewer): string | null {
  switch (resource.kind) {
    case 'discovery':
    case 'root':
      return 'Altay';
    case 'principals':
      return 'People';
    case 'principal':
      return viewer.username;
    case 'homes':
    case 'home':
      return resource.type === 'calendar' ? 'Calendars' : 'Contacts';
    case 'collection':
      return resource.collection.props.displayName || resource.collection.path;
    case 'item':
      return null;
  }
}

const READING = ['read'];
const WRITING = [
  'read',
  'write',
  'write-properties',
  'write-content',
  'bind',
  'unbind',
];

/** Spelled out in full: apps look for different names. */
export function privileges(resource: Resource, viewer: Viewer): string[] {
  switch (resource.kind) {
    case 'home':
      return viewer.mayCreate ? WRITING : READING;
    case 'collection':
    case 'item':
      return resource.collection.access === 'write' ? WRITING : READING;
    default:
      return READING;
  }
}

/** RFC 3744, section 9: these work on every collection here. */
const COMMON_REPORTS = [
  el(DAV, 'expand-property'),
  el(DAV, 'principal-property-search'),
  el(DAV, 'principal-search-property-set'),
];

export function supportedReports(
  resource: Resource,
  viewer: Viewer,
): Element[] {
  const sync = viewer.usesTokens ? [el(DAV, 'sync-collection')] : [];
  switch (resource.kind) {
    case 'home':
      // Apple's calendar app uses this report on calendars only if their home lists it.
      return [...COMMON_REPORTS, ...sync];
    case 'collection':
    case 'item': {
      const own = resource.collection.type === 'calendar'
        ? [el(CALDAV, 'calendar-query'), el(CALDAV, 'calendar-multiget')]
        : [
          el(CARDDAV, 'addressbook-query'),
          el(CARDDAV, 'addressbook-multiget'),
        ];
      return resource.kind === 'collection'
        ? [...COMMON_REPORTS, ...own, ...sync]
        : [el(DAV, 'expand-property'), ...own];
    }
    default:
      return COMMON_REPORTS;
  }
}

/** Mail address of the user, if the username is one. */
function mailOf(viewer: Viewer): string | null {
  return /^[^@\s]+@[^@\s]+$/.test(viewer.username) ? viewer.username : null;
}

function ofPrincipal(
  value: (viewer: Viewer) => Value,
): Property['value'] {
  return (resource, viewer) =>
    resource.kind === 'principal' ? value(viewer) : null;
}

const PROPERTIES: Property[] = [
  {
    ns: DAV,
    name: 'resourcetype',
    common: true,
    value: (resource) => resourceType(resource),
  },
  {
    ns: DAV,
    name: 'displayname',
    common: true,
    value: (resource, viewer) => text(displayName(resource, viewer)),
  },
  {
    ns: DAV,
    name: 'getetag',
    common: true,
    value: (resource) => resource.kind === 'item' ? [resource.item.etag] : null,
  },
  {
    ns: DAV,
    name: 'getcontenttype',
    common: true,
    value: (resource) =>
      resource.kind === 'item'
        ? [CONTENT_TYPE[resource.collection.type]]
        : null,
  },
  {
    ns: DAV,
    name: 'getcontentlength',
    common: true,
    needsBody: true,
    value: (resource) =>
      resource.kind === 'item' && resource.item.body !== undefined
        ? text(new TextEncoder().encode(resource.item.body).byteLength)
        : null,
  },
  {
    ns: DAV,
    name: 'current-user-principal',
    value: (_, viewer) => [href(principalHref(viewer.username))],
  },
  {
    ns: DAV,
    name: 'principal-collection-set',
    value: () => [href(principalsHref)],
  },
  {
    ns: DAV,
    name: 'owner',
    value: (resource, viewer) =>
      resource.kind === 'item' || resource.kind === 'collection' ||
        resource.kind === 'home' || resource.kind === 'principal'
        ? [href(principalHref(viewer.username))]
        : null,
  },
  {
    ns: DAV,
    name: 'current-user-privilege-set',
    value: (resource, viewer) =>
      privileges(resource, viewer).map((name) =>
        el(DAV, 'privilege', el(DAV, name))
      ),
  },
  {
    ns: DAV,
    name: 'supported-report-set',
    value: (resource, viewer) =>
      supportedReports(resource, viewer).map((report) =>
        el(DAV, 'supported-report', el(DAV, 'report', report))
      ),
  },
  {
    ns: DAV,
    name: 'principal-URL',
    // On every URL: the contacts app of macOS 27 asks for nothing else.
    value: (_, viewer) => [href(principalHref(viewer.username))],
  },
  {
    ns: DAV,
    name: 'alternate-URI-set',
    value: ofPrincipal(() => []),
  },
  {
    ns: DAV,
    name: 'group-membership',
    value: ofPrincipal(() => []),
  },
  {
    ns: CALDAV,
    name: 'calendar-home-set',
    value: ofPrincipal((viewer) => [
      href(homeHref('calendar', viewer.username)),
    ]),
  },
  {
    ns: CARDDAV,
    name: 'addressbook-home-set',
    value: ofPrincipal((viewer) => [
      href(homeHref('contacts', viewer.username)),
    ]),
  },
  {
    ns: CALDAV,
    name: 'calendar-user-address-set',
    value: ofPrincipal((viewer) => {
      const mail = mailOf(viewer);
      return [
        ...(mail === null ? [] : [href(`mailto:${mail}`)]),
        href(principalHref(viewer.username)),
      ];
    }),
  },
  {
    ns: CALSERVER,
    name: 'email-address-set',
    value: ofPrincipal((viewer) => {
      const mail = mailOf(viewer);
      return mail === null ? null : [el(CALSERVER, 'email-address', mail)];
    }),
  },
  {
    ns: DAV,
    name: 'sync-token',
    value: ofCollection(
      null,
      (resource, viewer) => viewer.usesTokens ? [resource.token] : null,
    ),
  },
  {
    ns: CALSERVER,
    name: 'getctag',
    value: ofCollection(null, (resource) => [resource.token]),
  },
  {
    ns: CALDAV,
    name: 'calendar-description',
    value: ofCollection(
      'calendar',
      ({ collection }) => text(collection.props.description),
    ),
  },
  {
    ns: CARDDAV,
    name: 'addressbook-description',
    value: ofCollection(
      'contacts',
      ({ collection }) => text(collection.props.description),
    ),
  },
  {
    ns: CALDAV,
    name: 'calendar-timezone',
    value: ofCollection(
      'calendar',
      ({ collection }) => text(collection.props.timezone),
    ),
  },
  {
    ns: APPLE,
    name: 'calendar-color',
    value: ofCollection(
      'calendar',
      ({ collection }) => text(collection.props.color),
    ),
  },
  {
    ns: APPLE,
    name: 'calendar-order',
    value: ofCollection(
      'calendar',
      ({ collection }) => text(collection.props.order),
    ),
  },
  {
    ns: CALDAV,
    name: 'supported-calendar-component-set',
    value: ofCollection(
      'calendar',
      ({ collection }) =>
        collection.props.components.map((name) =>
          withAttrs(el(CALDAV, 'comp'), { name })
        ),
    ),
  },
  {
    ns: CALDAV,
    name: 'supported-calendar-data',
    value: ofCollection('calendar', () => [
      withAttrs(el(CALDAV, 'calendar-data'), {
        'content-type': 'text/calendar',
        version: '2.0',
      }),
    ]),
  },
  {
    // Only 3.0: an app that is told about 4.0 writes it, and others cannot read it.
    ns: CARDDAV,
    name: 'supported-address-data',
    value: ofCollection('contacts', () => [
      withAttrs(el(CARDDAV, 'address-data-type'), {
        'content-type': 'text/vcard',
        version: '3.0',
      }),
    ]),
  },
  {
    ns: CALDAV,
    name: 'max-resource-size',
    value: ofCollection('calendar', () => text(MAX_ITEM_BYTES)),
  },
  {
    ns: CARDDAV,
    name: 'max-resource-size',
    value: ofCollection('contacts', () => text(MAX_ITEM_BYTES)),
  },
  {
    ns: CALDAV,
    name: 'supported-collation-set',
    value: ofCollection('calendar', () => collations(CALDAV)),
  },
  {
    ns: CARDDAV,
    name: 'supported-collation-set',
    value: ofCollection('contacts', () => collations(CARDDAV)),
  },
];

function collations(ns: string): Element[] {
  return COLLATIONS.map((name) => el(ns, 'supported-collation', name));
}

const BY_NAME = new Map(
  PROPERTIES.map((property) => [
    propertyKey(property.ns, property.name),
    property,
  ]),
);

export function propertyKey(ns: string, name: string): string {
  return `${ns} ${name}`;
}

export function isLive(ns: string, name: string): boolean {
  return BY_NAME.has(propertyKey(ns, name));
}

export function needsBody(ns: string, name: string): boolean {
  return BY_NAME.get(propertyKey(ns, name))?.needsBody === true;
}

/** The property with its value, or `null` if the resource does not have it. */
export function readProperty(
  resource: Resource,
  ns: string,
  name: string,
  viewer: Viewer,
): Element | null {
  const value = BY_NAME.get(propertyKey(ns, name))?.value(resource, viewer);
  return value ? el(ns, name, ...value) : null;
}

/** All properties the resource has. */
export function listProperties(
  resource: Resource,
  viewer: Viewer,
  commonOnly: boolean,
): Element[] {
  return PROPERTIES
    .filter((property) => !commonOnly || property.common === true)
    .map(({ ns, name }) => readProperty(resource, ns, name, viewer))
    .filter((element) => element !== null);
}
