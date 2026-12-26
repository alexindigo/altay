// Filters of `calendar-query` and `addressbook-query`, from XML to the types of the content layer.
import type {
  CalendarPropFilter,
  CompFilter,
  ContactFilter,
  ContactPropFilter,
  ParamFilter,
  TextMatch,
  TimeRange,
} from '#altay/contract/content.ts';
import { DavError } from './http.ts';
import { CALDAV, CARDDAV } from './names.ts';
import { child, children, el, type Element, textOf, withAttrs } from './xml.ts';

function invalidFilter(): DavError {
  return new DavError(403, el(CALDAV, 'valid-filter'));
}

/** `20250131T235959Z` as milliseconds, `null` when it is not a UTC date with time. */
export function parseUtc(text: string): number | null {
  const match = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(text.trim());
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  // `Date.UTC` would read the years 0 to 99 as 1900 to 1999.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day ||
    hour > 23 || minute > 59 || second > 60
  ) return null;
  return date.setUTCHours(hour, minute, second);
}

/** RFC 4791, section 9.9: one of the two may be missing. `null` when it is wrong. */
export function parseTimeRange(element: Element): TimeRange | null {
  const { start, end } = element.attrs;
  if (start === undefined && end === undefined) return null;
  const range = {
    start: start === undefined ? null : parseUtc(start),
    end: end === undefined ? null : parseUtc(end),
  };
  if (start !== undefined && range.start === null) return null;
  if (end !== undefined && range.end === null) return null;
  return range.start !== null && range.end !== null && range.end <= range.start
    ? null
    : range;
}

function readRange(parent: Element): TimeRange | null {
  const element = child(parent, CALDAV, 'time-range');
  if (element === null) return null;
  const range = parseTimeRange(element);
  if (range === null) throw invalidFilter();
  return range;
}

type Collation = TextMatch['collation'];

/** RFC 4791, section 7.5, and RFC 6352, section 8.3: the default differs. */
function readCollation(element: Element): Collation {
  const own = element.ns === CARDDAV ? 'i;unicode-casemap' : 'i;ascii-casemap';
  const name = element.attrs.collation ?? 'default';
  if (name === 'default') return own;
  if (
    name === 'i;ascii-casemap' || name === 'i;octet' ||
    name === 'i;unicode-casemap'
  ) return name;
  throw new DavError(403, el(element.ns, 'supported-collation'));
}

function readMatchType(element: Element): TextMatch['type'] {
  const type = element.attrs['match-type'] ?? 'contains';
  if (
    type === 'equals' || type === 'contains' || type === 'starts-with' ||
    type === 'ends-with'
  ) return type;
  throw new DavError(400);
}

function readTextMatch(element: Element): TextMatch {
  return {
    text: textOf(element),
    negate: element.attrs['negate-condition'] === 'yes',
    collation: readCollation(element),
    type: readMatchType(element),
  };
}

function nameOf(element: Element, wrong: () => DavError): string {
  const name = element.attrs.name?.trim().toUpperCase();
  if (!name) throw wrong();
  return name;
}

function readParams(parent: Element, wrong: () => DavError): ParamFilter[] {
  return children(parent, parent.ns, 'param-filter').map((element) => {
    const match = child(element, element.ns, 'text-match');
    return {
      name: nameOf(element, wrong),
      absent: child(element, element.ns, 'is-not-defined') !== null,
      match: match === null ? null : readTextMatch(match),
    };
  });
}

/** Which components may be inside which (RFC 5545). Others are left to the content layer. */
const PARENTS: Record<string, string[]> = {
  VEVENT: ['VCALENDAR'],
  VTODO: ['VCALENDAR'],
  VJOURNAL: ['VCALENDAR'],
  VFREEBUSY: ['VCALENDAR'],
  VTIMEZONE: ['VCALENDAR'],
  VALARM: ['VEVENT', 'VTODO'],
  STANDARD: ['VTIMEZONE'],
  DAYLIGHT: ['VTIMEZONE'],
  VCALENDAR: [],
};

/** Components and properties that have a time (RFC 4791, section 9.9). */
const TIMED_COMPONENTS = ['VEVENT', 'VTODO', 'VJOURNAL', 'VFREEBUSY', 'VALARM'];
const TIMED_PROPERTIES = [
  'DTSTART',
  'DTEND',
  'DUE',
  'COMPLETED',
  'CREATED',
  'DTSTAMP',
  'LAST-MODIFIED',
  'RECURRENCE-ID',
  'EXDATE',
  'RDATE',
  'TRIGGER',
  'FREEBUSY',
];

/** Reads the time range of a filter, if its component or property can have one. */
function readRangeOf(
  element: Element,
  name: string,
  timed: string[],
): TimeRange | null {
  const range = readRange(element);
  if (range === null || timed.includes(name)) return range;
  if (!name.startsWith('X-')) throw invalidFilter();
  const unsupported = withAttrs(el(CALDAV, element.name), { name });
  throw new DavError(403, el(CALDAV, 'supported-filter', unsupported));
}

function readPropFilter(element: Element): CalendarPropFilter {
  const name = nameOf(element, invalidFilter);
  const range = readRangeOf(element, name, TIMED_PROPERTIES);
  const match = child(element, CALDAV, 'text-match');
  return {
    name,
    absent: child(element, CALDAV, 'is-not-defined') !== null,
    range,
    match: match === null
      ? null
      : { ...readTextMatch(match), type: 'contains' },
    params: readParams(element, invalidFilter),
  };
}

function readCompFilter(element: Element, parent: string | null): CompFilter {
  const name = nameOf(element, invalidFilter);
  if (parent === null) {
    if (name !== 'VCALENDAR') throw invalidFilter();
  } else if (PARENTS[name]?.includes(parent) === false) throw invalidFilter();
  return {
    name,
    absent: child(element, CALDAV, 'is-not-defined') !== null,
    range: readRangeOf(element, name, TIMED_COMPONENTS),
    props: children(element, CALDAV, 'prop-filter').map(readPropFilter),
    comps: children(element, CALDAV, 'comp-filter')
      .map((entry) => readCompFilter(entry, name)),
  };
}

/** `query` is the `calendar-query` element. Throws the `valid-filter` answer. */
export function readCalendarFilter(query: Element): CompFilter {
  const filter = child(query, CALDAV, 'filter');
  const roots = filter === null ? [] : children(filter, CALDAV, 'comp-filter');
  if (roots.length !== 1) throw invalidFilter();
  return readCompFilter(roots[0], null);
}

function readTest(element: Element): 'anyof' | 'allof' {
  const test = element.attrs.test ?? 'anyof';
  if (test === 'anyof' || test === 'allof') return test;
  throw new DavError(400);
}

function readContactProp(element: Element): ContactPropFilter {
  const wrong = () => new DavError(400);
  return {
    name: nameOf(element, wrong),
    test: readTest(element),
    absent: child(element, CARDDAV, 'is-not-defined') !== null,
    matches: children(element, CARDDAV, 'text-match').map(readTextMatch),
    params: readParams(element, wrong),
  };
}

/** A query without a filter finds everything. */
export function readContactFilter(query: Element): ContactFilter {
  const filter = child(query, CARDDAV, 'filter');
  return filter === null ? { test: 'anyof', props: [] } : {
    test: readTest(filter),
    props: children(filter, CARDDAV, 'prop-filter').map(readContactProp),
  };
}
