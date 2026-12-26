// Do two texts mean the same moments, although they describe their time zones differently? Apps write the same zone with
// other rules, other names and other years, but a changed zone moves the event.
//
// Two definitions are the same when they give the same offsets during the whole stretch from the earliest reminder to
// the latest end that the item can have. That can be more than it needs, so when in doubt they differ.
import { DAY, dayNumber } from './dates.ts';
import { Budget, ContentError, Undecided } from './limits.ts';
import type { Component, Property } from './lines.ts';
import { paramOf, propertiesOf, propertyOf, textOf, valuesOf } from './tree.ts';
import { readDuration, readWritten, roughLength } from './values.ts';
import { namedZone, writtenZone, type Zone } from './zone.ts';

/** How long the zones of an endless series are compared. No person changes a zone for later than that. */
const YEARS = 50 * 366 * DAY;
const AT_LEAST_UNTIL = dayNumber(2077, 1, 1) * DAY;

/** For two texts that differ in nothing but their time zones. */
export function giveSameTimes(one: Component, other: Component): boolean {
  try {
    const parts = [...inside(one)];
    for (const name of zoneNames(parts)) {
      const [a, b] = [definitionsOf(one, name), definitionsOf(other, name)];
      if (JSON.stringify(a.map(plain)) === JSON.stringify(b.map(plain))) {
        continue;
      }
      const stretch = stretchOf(parts);
      const [here, there] = [a, b].map((definitions) =>
        JSON.stringify([...offsetsDuring(zoneOf(definitions, name), stretch)])
      );
      if (here !== there) return false;
    }
    return true;
  } catch (error) {
    if (error instanceof ContentError || error instanceof Undecided) {
      return false;
    }
    throw error;
  }
}

const isZone = ({ name }: Component) => name === 'vtimezone';

/** Everything but the time zones. */
function* inside(root: Component): Generator<Component> {
  if (isZone(root)) return;
  yield root;
  for (const component of root.components) yield* inside(component);
}

function zoneNames(parts: Component[]): Set<string> {
  return new Set(
    parts.flatMap(({ properties }) =>
      properties.flatMap((property) => paramOf(property, 'tzid') ?? [])
    ),
  );
}

function definitionsOf(root: Component, name: string): Component[] {
  return root.components.filter((one) =>
    isZone(one) &&
    propertiesOf(one, 'tzid').some((tzid) => textOf(tzid).trim() === name)
  );
}

const plain = ({ name, properties, components }: Component): unknown => [
  name,
  properties.map(({ text }) => text),
  components.map(plain),
];

/** Throws `ContentError` when it is not clear which zone is meant. */
function zoneOf(definitions: Component[], name: string): Zone {
  if (definitions.length > 1) throw new ContentError('a zone is given twice');
  const zone = definitions.length === 0
    ? namedZone(name)
    : writtenZone(definitions[0], new Budget());
  if (zone === null) throw new ContentError('an unknown time zone');
  return zone;
}

type Stretch = { from: number; to: number };

/** The offset at the start, and each moment when it becomes another one. */
function* offsetsDuring(
  zone: Zone,
  { from, to }: Stretch,
): Generator<[number, number]> {
  let at: number | null = from;
  let last = NaN;
  while (at !== null) {
    const offset = zone.toWall(at) - at;
    if (offset !== last) yield [at, offset];
    last = offset;
    at = zone.nextChange(at, to);
  }
}

const DATES = [
  'dtstart',
  'dtend',
  'due',
  'recurrence-id',
  'rdate',
  'exdate',
];
const LENGTHS = ['duration', 'trigger'];

/**
 * From before the first date to after the last one, by all lengths of the item together: how long it lasts, how
 * early it reminds, and how often again. Throws `ContentError` for a date that cannot be read.
 */
function stretchOf(parts: Component[]): Stretch {
  const walls: number[] = [];
  // Two days, because the dates can be in any zone.
  let margin = 2 * DAY;
  const rules: Property[] = [];
  for (const part of parts) {
    const times = 1 + repeatsOf(part);
    for (const property of part.properties) {
      const { name } = property;
      if (name === 'rrule' || name === 'exrule') rules.push(property);
      const isDate = DATES.includes(name) || paramOf(property, 'tzid') !== null;
      if (!isDate && !LENGTHS.includes(name)) continue;
      for (const value of valuesOf(property).flat()) {
        const length = readDuration(value);
        if (length !== null) margin += times * Math.abs(roughLength(length));
        else walls.push(readWritten(value).wall);
      }
    }
  }
  // Not `Math.max(...walls)`: there can be very many.
  let [first, last] = [Infinity, -Infinity];
  for (const wall of walls) {
    first = Math.min(first, wall);
    last = Math.max(last, wall);
  }
  const end = rules.reduce(
    (end, rule) => Math.max(end, endOf(rule, last)),
    last,
  );
  return { from: first - margin, to: end + margin };
}

/** How often a reminder comes again. */
function repeatsOf(part: Component): number {
  const repeat = propertyOf(part, 'repeat');
  if (repeat === null) return 0;
  const times = Number(repeat.value);
  if (!Number.isSafeInteger(times) || times < 0) {
    throw new ContentError('a number is not readable');
  }
  return times;
}

function endOf({ value }: Property, last: number): number {
  const until = value.trim().toUpperCase().split(';')
    .find((part) => part.startsWith('UNTIL='));
  return until === undefined
    ? Math.max(last + YEARS, AT_LEAST_UNTIL)
    : readWritten(until.slice(6)).wall;
}
