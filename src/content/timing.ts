// What the components of a calendar item say about their time.
import { type Budget, ContentError } from './limits.ts';
import { readRule, type Rule } from './rule.ts';
import {
  type Component,
  paramOf,
  propertiesOf,
  type Property,
  propertyOf,
} from './tree.ts';
import {
  type Duration,
  readDuration,
  readWritten,
  type Written,
} from './values.ts';
import { namedZone, UTC, writtenZone, type Zone } from './zone.ts';

/**
 * A date or time together with its zone. A date without time and a time without zone are floating: the
 * query says in which zone they are.
 */
export type Moment = Written & { zone: Zone; isFloating: boolean };

export type End =
  | { kind: 'moment'; moment: Moment }
  | { kind: 'duration'; duration: Duration };

/** What a component says about its time. */
export type Timing = {
  component: Component;
  /** DTSTART, or DUE for a task without a start. `null` for an item without a date. */
  start: Moment | null;
  end: End | null;
  rules: Rule[];
  dates: { moment: Moment; end: End | null }[];
  excluded: Moment[];
  /** RECURRENCE-ID: the instance that this component replaces. */
  replaces: Moment | null;
  /** RANGE=THISANDFUTURE: it also replaces all later ones. */
  andLater: boolean;
};

/** Finds the zone for a TZID. */
export class Zones {
  readonly floating: Zone;
  #written = new Map<string, Component>();
  #known = new Map<string, Zone>();
  #budget: Budget;

  constructor(calendar: Component, floating: Zone, budget: Budget) {
    this.floating = floating;
    this.#budget = budget;
    for (const component of calendar[2]) {
      if (component[0] !== 'vtimezone') continue;
      const name = propertyOf(component, 'tzid');
      if (name) this.#written.set(String(name[3]), component);
    }
  }

  /** The VTIMEZONE of this name, else the zone of the system, else floating time. */
  find(name: string): Zone {
    const known = this.#known.get(name);
    if (known) return known;
    const zone = this.#read(name) ?? namedZone(name) ?? this.floating;
    this.#known.set(name, zone);
    return zone;
  }

  #read(name: string): Zone | null {
    const component = this.#written.get(name);
    if (!component) return null;
    try {
      return writtenZone(component, this.#budget);
    } catch (error) {
      if (error instanceof ContentError) return null;
      throw error;
    }
  }
}

export function readMoment(
  value: unknown,
  zoneName: string | null,
  zones: Zones,
): Moment {
  const written = readWritten(value);
  const isZoned = !written.isDate && !written.isUtc && zoneName !== null;
  const zone = written.isUtc
    ? UTC
    : isZoned
    ? zones.find(zoneName)
    : zones.floating;
  const isFloating = !written.isUtc && zone === zones.floating;
  return { ...written, zone, isFloating };
}

export function momentOf(
  component: Component,
  name: string,
  zones: Zones,
): Moment | null {
  const found = propertiesOf(component, name);
  if (found.length > 1) throw new ContentError('a date is given twice');
  if (found.length === 0) return null;
  return readMoment(found[0][3], paramOf(found[0], 'tzid'), zones);
}

function readPeriod(value: unknown, zone: string | null, zones: Zones) {
  if (!Array.isArray(value)) {
    return { moment: readMoment(value, zone, zones), end: null };
  }
  const duration = readDuration(value[1]);
  const end: End = duration
    ? { kind: 'duration', duration }
    : { kind: 'moment', moment: readMoment(value[1], zone, zones) };
  return { moment: readMoment(value[0], zone, zones), end };
}

/** The values of a property that can be repeated and can have several values. Empty ones are left out. */
function valuesOf(component: Component, name: string): [unknown, Property][] {
  return propertiesOf(component, name).flatMap((property) =>
    property.slice(3)
      .filter((value) => !/^[-:T]*$/.test(String(value)))
      .map((value): [unknown, Property] => [value, property])
  );
}

function readEnd(component: Component, zones: Zones): End | null {
  const name = component[0] === 'vtodo' ? 'due' : 'dtend';
  const moment = momentOf(component, name, zones);
  if (moment) return { kind: 'moment', moment };
  const property = propertyOf(component, 'duration');
  if (!property) return null;
  const duration = readDuration(property[3]);
  if (!duration) throw new ContentError('a duration is not readable');
  return { kind: 'duration', duration };
}

/** Throws `ContentError` if a date, duration or rule is not readable. */
export function readTiming(component: Component, zones: Zones): Timing {
  const start = momentOf(component, 'dtstart', zones);
  const end = readEnd(component, zones);
  const due = end?.kind === 'moment' ? end.moment : null;
  const replaced = propertyOf(component, 'recurrence-id');
  const range = replaced && paramOf(replaced, 'range');
  return {
    component,
    start: start ?? due,
    end,
    rules: propertiesOf(component, 'rrule').map((rule) => readRule(rule[3])),
    dates: valuesOf(component, 'rdate').map(([value, property]) =>
      readPeriod(value, paramOf(property, 'tzid'), zones)
    ),
    excluded: valuesOf(component, 'exdate').map(([value, property]) =>
      readMoment(value, paramOf(property, 'tzid'), zones)
    ),
    replaces: momentOf(component, 'recurrence-id', zones),
    andLater: range?.toUpperCase() === 'THISANDFUTURE',
  };
}

export function utcOf(moment: Moment): number {
  return moment.zone.toUtc(moment.wall);
}
