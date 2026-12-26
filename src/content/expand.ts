// RFC 4791, section 9.6.5: every instance in a range as an event of its own, in UTC.
import { DAY } from './dates.ts';
import { type Budget, ContentError, Undecided } from './limits.ts';
import {
  alarmBase,
  alarmTime,
  instanceOverlaps,
  undatedOverlaps,
} from './overlap.ts';
import { type Instance, type Range, Schedule } from './schedule.ts';
import {
  type Moment,
  readMoment,
  readTiming,
  type Timing,
  utcOf,
  type Zones,
} from './timing.ts';
import { type Component, makeProperty, type Property } from './lines.ts';
import { paramOf, writeComponent } from './tree.ts';
import {
  type Duration,
  readDuration,
  roughLength,
  writeWritten,
} from './values.ts';
import { UTC } from './zone.ts';

/** The largest answer, in characters. */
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

/** Parameters without the ones that no longer hold. */
function paramsWithout(params: Property['params'], ...names: string[]) {
  return new Map([...params].filter(([name]) => !names.includes(name)));
}

function writeMomentProperty(
  name: string,
  params: Property['params'],
  moment: Moment,
): Property {
  const rest = paramsWithout(params, 'tzid', 'range', 'value');
  if (moment.isDate) rest.set('value', ['DATE']);
  return makeProperty(name, rest, writeMoment(moment));
}

/** A property without its reference to a time zone. */
function withoutZone(property: Property, zones: Zones): Property {
  const zone = paramOf(property, 'tzid');
  if (zone === null) return property;
  const convert = (value: string) => {
    try {
      return writeMoment(readMoment(value, zone, zones));
    } catch (error) {
      // Not a time at all, for example in a property that only one app knows.
      if (error instanceof ContentError) return value;
      throw error;
    }
  };
  return makeProperty(
    property.name,
    paramsWithout(property.params, 'tzid'),
    property.value.split(',').map(convert).join(','),
  );
}

function componentWithoutZones(component: Component, zones: Zones): Component {
  return {
    name: component.name,
    properties: component.properties.map((property) =>
      withoutZone(property, zones)
    ),
    components: component.components.map((child) =>
      componentWithoutZones(child, zones)
    ),
  };
}

/** The end of an instance, written like `form`: as a date, as a floating time or in UTC. */
function endMoment(end: number, form: Moment): Moment {
  if (!form.isFloating) {
    // Not through the local time, which can come twice.
    return {
      wall: end,
      isDate: false,
      isUtc: true,
      isFloating: false,
      zone: UTC,
    };
  }
  const wall = form.zone.toWall(end);
  return { ...form, wall: form.isDate ? Math.round(wall / DAY) * DAY : wall };
}

/** Days on the clock have another length in UTC when the clocks change between the two times. */
function writeDuration(
  property: Property,
  given: Duration,
  exact: number,
): Property {
  if (exact === roughLength(given)) return property;
  const text = `${exact < 0 ? '-' : ''}PT${Math.abs(exact) / 1000}S`;
  return makeProperty(property.name, property.params, text);
}

/** The end as DTEND, DUE or DURATION, like the component gives it. */
function writeEnd(
  property: Property,
  { end: given }: Timing,
  { start, utc, end }: Instance,
): Property {
  if (end === null || given === null) return property;
  if (given.kind === 'moment') {
    const { name, params } = property;
    return writeMomentProperty(name, params, endMoment(end, given.moment));
  }
  return start.isDate
    ? property
    : writeDuration(property, given.duration, end - utc);
}

/** A component inside an instance. An alarm keeps the moment it goes off. */
function writeChild(
  child: Component,
  instance: Instance,
  zones: Zones,
): Component {
  const written = componentWithoutZones(child, zones);
  if (child.name !== 'valarm' || instance.start.isFloating) return written;
  const properties = written.properties.map((property) => {
    const offset = property.name === 'trigger' &&
      readDuration(property.value.trim());
    if (!offset) return property;
    const toEnd = paramOf(property, 'related')?.toUpperCase() === 'END';
    const exact = alarmTime(offset, toEnd, instance) -
      alarmBase(toEnd, instance);
    return writeDuration(property, offset, exact);
  });
  return { ...written, properties };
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
  const properties = component.properties
    .filter(({ name }) => !REPEATING.includes(name))
    .map((property) => {
      const { name, params } = property;
      if (name === 'dtstart') {
        return writeMomentProperty(name, params, instance.start);
      }
      return ['dtend', 'due', 'duration'].includes(name)
        ? writeEnd(property, timing, instance)
        : withoutZone(property, zones);
    });
  if (timing.end === null && instance.end !== null) {
    // Only this instance has an end, from the period of an RDATE.
    const end = endMoment(instance.end, { ...instance.start, isDate: false });
    const name = component.name === 'vtodo' ? 'due' : 'dtend';
    properties.push(writeMomentProperty(name, new Map(), end));
  }
  if (repeats && !isFirst) {
    const name = 'recurrence-id';
    properties.push(writeMomentProperty(name, new Map(), instance.original));
  }
  return {
    name: component.name,
    properties,
    components: component.components.map((child) =>
      writeChild(child, instance, zones)
    ),
  };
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

/**
 * Writes the object with its instances in the range. Throws `Undecided` if the answer would be too large,
 * and `ContentError` if a time is not readable.
 */
export function expandCalendar(
  calendar: Component,
  range: Range,
  zones: Zones,
  budget: Budget,
): string {
  if (calendar.name !== 'vcalendar') throw new ContentError('not a calendar');
  const timings = calendar.components
    .filter(({ name }) => ['vevent', 'vtodo', 'vjournal'].includes(name))
    .map((component) => readTiming(component, zones));
  const schedule = new Schedule(timings, budget);
  const frame = writeComponent(
    componentWithoutZones({ ...calendar, components: [] }, zones),
  );
  const parts: { utc: number; text: string }[] = [];
  let size = 0;
  const count = (text: string) => {
    size += text.length + 2;
    if (size > MAX_EXPANDED) throw new Undecided('too much text');
  };
  const add = (utc: number, component: Component) => {
    const text = writeComponent(component).join('\r\n');
    count(text);
    parts.push({ utc, text });
  };
  frame.forEach(count);
  for (const timing of timings) {
    if (!timing.start && undatedOverlaps(timing.component, range)) {
      add(-Infinity, componentWithoutZones(timing.component, zones));
    }
    for (const instance of instancesIn(schedule, timing, range)) {
      add(instance.utc, writeInstance(timing, instance, zones));
    }
  }
  parts.sort((a, b) => a.utc === b.utc ? 0 : a.utc - b.utc);
  const items = parts.map(({ text }) => text);
  return [...frame.slice(0, -1), ...items, ...frame.slice(-1), ''].join('\r\n');
}
