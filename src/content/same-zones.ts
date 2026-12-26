// Do two texts mean the same moments, although they describe their time zones differently? Apps write the same zone with
// other rules, other names and other years, but a changed zone moves the event.
//
// Compared are the offsets that the zones give for the dates of the item. When that cannot be told, they differ.
import { DAY, dayNumber, modulo } from './dates.ts';
import { Budget, ContentError, Undecided } from './limits.ts';
import type { Component, Property } from './lines.ts';
import { paramOf, propertiesOf, textOf, valuesOf } from './tree.ts';
import { readDuration, readWritten } from './values.ts';
import { namedZone, writtenZone, type Zone } from './zone.ts';

/** How long the zones of an endless series are compared. No person changes a zone for later than that. */
const YEARS = 50 * 366 * DAY;
const AT_LEAST_UNTIL = dayNumber(2077, 1, 1) * DAY;
/** An item from long ago would take too many days to compare. */
const LONGEST = 150 * 366 * DAY;

/** For two texts that differ in nothing but their time zones. */
export function giveSameTimes(one: Component, other: Component): boolean {
  try {
    for (const [name, walls] of wallTimes(one)) {
      const [a, b] = [definitionsOf(one, name), definitionsOf(other, name)];
      if (JSON.stringify(a.map(plain)) === JSON.stringify(b.map(plain))) {
        continue;
      }
      const [here, there] = [zoneOf(a, name), zoneOf(b, name)];
      for (const wall of walls()) {
        if (here.toUtc(wall) !== there.toUtc(wall)) return false;
      }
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

function* inside(root: Component): Generator<Component> {
  if (isZone(root)) return;
  yield root;
  for (const component of root.components) yield* inside(component);
}

/** For each zone that the item names, all times on the wall that it needs. */
function wallTimes(root: Component): Map<string, () => Iterable<number>> {
  const parts = [...inside(root)];
  const given = new Map<string, number[]>();
  for (const part of parts) {
    for (const property of part.properties) {
      const name = paramOf(property, 'tzid');
      if (name === null) continue;
      const walls = given.get(name) ?? [];
      walls.push(...wallsOf(part, property));
      given.set(name, walls);
    }
  }
  const rules = parts.flatMap((part) => [
    ...propertiesOf(part, 'rrule'),
    ...propertiesOf(part, 'exrule'),
  ]);
  return new Map(
    [...given].map(([name, walls]) => [
      name,
      () => rules.length === 0 ? walls : seriesOf(walls, rules),
    ]),
  );
}

/** Throws `ContentError` if one is no date. */
function wallsOf(part: Component, property: Property): number[] {
  const walls = valuesOf(property).flat().flatMap((value) =>
    readDuration(value) === null ? [readWritten(value).wall] : []
  );
  if (property.name !== 'dtstart') return walls;
  // Whole days of a duration follow the clock on the wall.
  const lengths = propertiesOf(part, 'duration').flatMap(valuesOf)
    .map((value) => readDuration(value)?.days ?? 0);
  return [
    ...walls,
    ...walls.flatMap((wall) => lengths.map((days) => wall + days * DAY)),
  ];
}

/** Each day at the times that are given, for as long as the series can last. */
function* seriesOf(walls: number[], rules: Property[]): Generator<number> {
  const [first, last] = [Math.min(...walls), Math.max(...walls)];
  const end = Math.max(last, ...rules.map((rule) => endOf(rule, last)));
  if (end - first > LONGEST) throw new Undecided('too many days');
  const times = new Set(walls.map((wall) => modulo(wall, DAY)));
  // One day more, because the end can be in UTC.
  for (let day = first - modulo(first, DAY); day <= end + DAY; day += DAY) {
    for (const time of times) yield day + time;
  }
}

/** Throws `ContentError` for a rule with other times than those of the first date. */
function endOf({ value }: Property, last: number): number {
  const parts = value.trim().toUpperCase().split(';');
  const isDaily = parts.some((part) =>
    /^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)$/.test(part)
  );
  if (!isDaily || parts.some((part) => /^BY(HOUR|MINUTE|SECOND)=/.test(part))) {
    throw new ContentError('a rule with times of its own');
  }
  const until = parts.find((part) => part.startsWith('UNTIL='));
  return until === undefined
    ? Math.max(last + YEARS, AT_LEAST_UNTIL)
    : readWritten(until.slice(6)).wall;
}
