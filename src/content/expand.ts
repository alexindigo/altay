// RFC 4791, section 9.6.5: every instance in a range as an event of its own, in UTC.
import { DAY } from './dates.ts';
import { type Budget, ContentError, Undecided } from './limits.ts';
import { instanceOverlaps, undatedOverlaps } from './overlap.ts';
import { type Instance, type Range, Schedule } from './schedule.ts';
import {
  type Moment,
  readMoment,
  readTiming,
  type Timing,
  utcOf,
  type Zones,
} from './timing.ts';
import {
  type Component,
  paramOf,
  type Property,
  writeComponent,
  writeProperty,
} from './tree.ts';
import { roughLength, writeWritten } from './values.ts';

/** About how long the answer can get, in characters. Later instances are left out. */
export const MAX_EXPANDED = 32 * 1024 * 1024;

const REPEATING = ['rrule', 'rdate', 'exdate', 'exrule', 'recurrence-id'];

/** Floating times and dates stay as they are, because no zone is known for them. */
function writeMoment(moment: Moment): string {
  const { isDate, isFloating, wall } = moment;
  return writeWritten({
    wall: isFloating ? wall : utcOf(moment),
    isDate,
    isUtc: !isFloating,
  });
}

function writeMomentProperty(
  name: string,
  params: Property[1],
  moment: Moment,
): Property {
  const { tzid: _, range: __, ...rest } = params;
  const type = moment.isDate ? 'date' : 'date-time';
  return [name, rest, type, writeMoment(moment)];
}

/** A property without its reference to a time zone. */
function withoutZone(property: Property, zones: Zones): Property {
  const zone = paramOf(property, 'tzid');
  if (zone === null) return property;
  const [name, { tzid: _, ...params }, type, ...values] = property;
  const convert = (value: unknown) => {
    try {
      const text = writeMoment(readMoment(value, zone, zones));
      // ical.js writes the values of properties it does not know as they are.
      return type === 'unknown' ? text.replaceAll(/[-:]/g, '') : text;
    } catch (error) {
      // Not a time at all, for example in a property that only one app knows.
      if (error instanceof ContentError) return value;
      throw error;
    }
  };
  return [name, params, type, ...values.map(convert)];
}

function componentWithoutZones(component: Component, zones: Zones): Component {
  return [
    component[0],
    component[1].map((property) => withoutZone(property, zones)),
    component[2].map((child) => componentWithoutZones(child, zones)),
  ];
}

/** The end as DTEND or DUE, like the component gives it, or as an exact duration if days differ. */
function writeEnd(
  property: Property,
  { end: given }: Timing,
  instance: Instance,
): Property {
  const { start, utc, end } = instance;
  if (end === null || given === null) return property;
  if (given.kind === 'moment') {
    const { zone, isDate } = given.moment;
    const moment = { ...given.moment, wall: zone.toWall(end) };
    const wall = isDate ? Math.round(moment.wall / DAY) * DAY : moment.wall;
    return writeMomentProperty(
      property[0],
      property[1],
      { ...moment, wall },
    );
  }
  const isExact = end - utc === roughLength(given.duration);
  return !start.isDate && !isExact
    ? [property[0], property[1], 'duration', `PT${(end - utc) / 1000}S`]
    : property;
}

function writeInstance(
  timing: Timing,
  instance: Instance,
  zones: Zones,
): Component {
  const { component, start } = timing;
  const isFirst = !timing.replaces && start !== null &&
    instance.original.wall === start.wall;
  const repeats = timing.replaces !== null || timing.rules.length > 0 ||
    timing.dates.length > 0;
  const properties = component[1]
    .filter(([name]) => !REPEATING.includes(name))
    .map((property) => {
      const [name, params] = property;
      if (name === 'dtstart') {
        return writeMomentProperty(name, params, instance.start);
      }
      return ['dtend', 'due', 'duration'].includes(name)
        ? writeEnd(property, timing, instance)
        : withoutZone(property, zones);
    });
  if (timing.end === null && instance.end !== null) {
    // Only this instance has an end, from the period of an RDATE.
    const end = writeWritten({
      wall: instance.end,
      isDate: false,
      isUtc: true,
    });
    properties.push(['dtend', {}, 'date-time', end]);
  }
  if (repeats && !isFirst) {
    const name = 'recurrence-id';
    properties.push(writeMomentProperty(name, {}, instance.original));
  }
  return [
    component[0],
    properties,
    component[2].map((child) => componentWithoutZones(child, zones)),
  ];
}

/** The instances of one component in the range, each once. */
function* instancesIn(
  schedule: Schedule,
  timing: Timing,
  range: Range,
): Generator<Instance> {
  const seen = new Set<number>();
  const reach = { before: 0, after: 0 };
  for (const instance of schedule.instancesOf(timing, range, reach)) {
    const original = utcOf(instance.original);
    if (seen.has(original)) continue;
    seen.add(original);
    if (instanceOverlaps(instance, timing, range)) yield instance;
  }
}

/** Writes the object with its instances in the range. Ends early when the budget or the size is spent. */
export function expandCalendar(
  calendar: Component,
  range: Range,
  zones: Zones,
  budget: Budget,
): string {
  if (calendar[0] !== 'vcalendar') throw new ContentError('not a calendar');
  const timed = calendar[2].filter(([name]) =>
    ['vevent', 'vtodo', 'vjournal'].includes(name)
  );
  const parts: { utc: number; text: string }[] = [];
  let size = 0;
  const add = (utc: number, component: Component) => {
    const text = writeComponent(component);
    size += text.length;
    if (size > MAX_EXPANDED) throw new Undecided('too much text');
    parts.push({ utc, text });
  };
  try {
    const timings = timed.map((component) => readTiming(component, zones));
    const schedule = new Schedule(timings, budget);
    for (const timing of timings) {
      if (!timing.start && undatedOverlaps(timing.component, range)) {
        add(-Infinity, componentWithoutZones(timing.component, zones));
      }
      for (const instance of instancesIn(schedule, timing, range)) {
        add(instance.utc, writeInstance(timing, instance, zones));
      }
    }
  } catch (error) {
    if (!(error instanceof Undecided)) throw error;
  }
  parts.sort((a, b) => a.utc === b.utc ? 0 : a.utc - b.utc);
  const lines = [
    'BEGIN:VCALENDAR',
    ...calendar[1].map((property) =>
      writeProperty(withoutZone(property, zones), 'icalendar', false)
    ),
    ...parts.map(({ text }) => text),
    'END:VCALENDAR',
  ];
  return lines.join('\r\n') + '\r\n';
}
