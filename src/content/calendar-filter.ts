// RFC 4791, section 9.7: which calendar items a query finds.
import type {
  CalendarPropFilter,
  CompFilter,
  TimeRange,
} from '#altay/contract/content.ts';
import { type Budget, ContentError, Undecided } from './limits.ts';
import type { Component } from './lines.ts';
import { matchesParam, matchesText } from './match.ts';
import {
  alarmOverlaps,
  alarmReach,
  alarmTime,
  instanceOverlaps,
  isWithin,
  readAlarm,
  undatedOverlaps,
} from './overlap.ts';
import { type Instance, type Range, type Reach, Schedule } from './schedule.ts';
import {
  momentOf,
  readTiming,
  type Timing,
  utcOf,
  type Zones,
} from './timing.ts';
import { propertiesOf, textOf } from './tree.ts';
import { UTC } from './zone.ts';

const ITEMS = ['vevent', 'vtodo', 'vjournal'];
const NO_REACH: Reach = { before: 0, after: 0 };

/** Everything that is needed to look into one calendar object. */
type Context = { zones: Zones; budget: Budget };
/** The time of an event, a task or a journal entry, and of its siblings with the same UID. */
type Time = { schedule: Schedule; timing: Timing };
/** `time` throws `ContentError` if it is not readable. An alarm has the time of its event or task. */
type Scope = { component: Component; time: (() => Time) | null };

function toRange({ start, end }: TimeRange): Range {
  return { start: start ?? -Infinity, end: end ?? Infinity };
}

/** What cannot be read or takes too long counts as in the range: an app can handle an item too many. */
function mayBeInRange(isInRange: () => boolean): boolean {
  try {
    return isInRange();
  } catch (error) {
    if (error instanceof ContentError || error instanceof Undecided) {
      return true;
    }
    throw error;
  }
}

function scopesIn(parent: Scope, name: string, context: Context): Scope[] {
  const components = parent.component.components.filter((child) =>
    child.name === name
  );
  if (!ITEMS.includes(name)) {
    return components.map((component) => ({ ...parent, component }));
  }
  let schedule: Schedule | null = null;
  const read = () => {
    const timings = components.map((component) =>
      readTiming(component, context.zones)
    );
    return new Schedule(timings, context.budget);
  };
  return components.map((component, index) => ({
    component,
    time: () => {
      schedule ??= read();
      return { schedule, timing: schedule.timings[index] };
    },
  }));
}

function anyInstance(
  { schedule, timing }: Time,
  range: Range,
  reach: Reach,
  test: (instance: Instance) => boolean,
): boolean {
  return schedule.instancesOf(timing, range, reach).some(test);
}

function alarmInRange({ component, time }: Scope, range: Range): boolean {
  if (!time) return false;
  const alarm = readAlarm(component);
  const { trigger } = alarm;
  if (trigger.kind === 'moment') {
    return alarmOverlaps(alarm, trigger.utc, UTC, range);
  }
  return anyInstance(time(), range, alarmReach(alarm), (instance) => {
    const first = alarmTime(trigger.offset, trigger.toEnd, instance);
    return alarmOverlaps(alarm, first, instance.start.zone, range);
  });
}

/** Time ranges have no meaning for other components, so nothing matches. */
function componentInRange(scope: Scope, range: Range): boolean {
  const { component, time } = scope;
  if (component.name === 'valarm') return alarmInRange(scope, range);
  if (!time) return false;
  const read = time();
  const { timing } = read;
  if (timing.component !== component) return false;
  if (!timing.start) return undatedOverlaps(component, range);
  return anyInstance(
    read,
    range,
    NO_REACH,
    (instance) => instanceOverlaps(instance, timing, range),
  );
}

/** The end of a component, which can follow from DURATION. */
function endName(component: Component): string {
  return component.name === 'vtodo' ? 'due' : 'dtend';
}

/** RFC 4791, section 9.9: DTSTART, DTEND and DUE have another value for each instance. */
function propertyInRange(
  name: string,
  { component, time }: Scope,
  range: Range,
  { zones }: Context,
): boolean {
  const hasProperty = propertiesOf(component, name).length > 0;
  const isEnd = name === endName(component);
  const isTimed = ITEMS.includes(component.name) && time !== null;
  if (isTimed && (isEnd || (name === 'dtstart' && hasProperty))) {
    return anyInstance(time(), range, NO_REACH, ({ utc, end }) => {
      const value = isEnd ? end : utc;
      return value !== null && isWithin(value, range);
    });
  }
  if (!['completed', 'created', 'dtstamp', 'last-modified'].includes(name)) {
    return false;
  }
  const moment = momentOf(component, name, zones);
  return moment !== null && isWithin(utcOf(moment), range);
}

function matchesProperty(
  filter: CalendarPropFilter,
  scope: Scope,
  context: Context,
): boolean {
  const name = filter.name.toLowerCase();
  const found = propertiesOf(scope.component, name);
  if (filter.absent) return found.length === 0;
  const { range, match, params } = filter;
  const isInRange = range === null ||
    mayBeInRange(() => propertyInRange(name, scope, toRange(range), context));
  if (!isInRange) return false;
  // DTEND and DUE can follow from DURATION. There is no property to look at then.
  if (range && found.length === 0) return params.every(({ absent }) => absent);
  return found.some((property) =>
    (match === null || matchesText(match, [textOf(property)])) &&
    params.every((param) => matchesParam(param, property))
  );
}

function matchesComponent(
  filter: CompFilter,
  parent: Scope,
  context: Context,
): boolean {
  const scopes = scopesIn(parent, filter.name.toLowerCase(), context);
  if (filter.absent) return scopes.length === 0;
  const { range } = filter;
  return scopes.some((scope) =>
    filter.props.every((prop) => matchesProperty(prop, scope, context)) &&
    filter.comps.every((comp) => matchesComponent(comp, scope, context)) &&
    (range === null ||
      mayBeInRange(() => componentInRange(scope, toRange(range))))
  );
}

export function calendarMatches(
  filter: CompFilter,
  calendar: Component,
  context: Context,
): boolean {
  const root = { name: '', properties: [], components: [calendar] };
  return matchesComponent(filter, { component: root, time: null }, context);
}
