// RFC 4791, section 9.7: which calendar items a query finds.
import type {
  CalendarPropFilter,
  CompFilter,
  TimeRange,
} from '#altay/contract/content.ts';
import type { Budget } from './limits.ts';
import { matchesParam, matchesText, valueText } from './match.ts';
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
import { type Component, propertiesOf } from './tree.ts';

const NO_REACH: Reach = { before: 0, after: 0 };

/** Everything that is needed to look into one calendar object. */
type Context = { zones: Zones; budget: Budget };
/** A component, with its time if it is an event, a task or a journal entry. */
type Scope = { component: Component; schedule?: Schedule; timing?: Timing };

function toRange({ start, end }: TimeRange): Range {
  return { start: start ?? -Infinity, end: end ?? Infinity };
}

function scopesIn(parent: Scope, name: string, context: Context): Scope[] {
  const components = parent.component[2].filter((child) => child[0] === name);
  if (!['vevent', 'vtodo', 'vjournal'].includes(name)) {
    return components.map((component) => ({ ...parent, component }));
  }
  const timings = components.map((component) =>
    readTiming(component, context.zones)
  );
  const schedule = new Schedule(timings, context.budget);
  return timings.map((timing) => ({
    component: timing.component,
    schedule,
    timing,
  }));
}

function anyInstance(
  { schedule, timing }: Scope,
  range: Range,
  reach: Reach,
  test: (instance: Instance) => boolean,
): boolean {
  if (!schedule || !timing) return false;
  return schedule.instancesOf(timing, range, reach).some(test);
}

function alarmInRange(scope: Scope, range: Range): boolean {
  const alarm = readAlarm(scope.component);
  if (!alarm) return false;
  const { trigger } = alarm;
  if (trigger.kind === 'moment') {
    return alarmOverlaps(alarm, trigger.utc, range);
  }
  return anyInstance(scope, range, alarmReach(alarm), (instance) => {
    const time = alarmTime(trigger.offset, trigger.toEnd, instance);
    return alarmOverlaps(alarm, time, range);
  });
}

/** Time ranges have no meaning for other components, so nothing matches. */
function componentInRange(scope: Scope, range: Range): boolean {
  const { component, timing } = scope;
  if (component[0] === 'valarm') return alarmInRange(scope, range);
  if (timing?.component !== component) return false;
  if (!timing.start) return undatedOverlaps(component, range);
  return anyInstance(
    scope,
    range,
    NO_REACH,
    (instance) => instanceOverlaps(instance, timing, range),
  );
}

/** Properties that differ for each instance, as RFC 4791, section 9.9 asks for their effective value. */
function instanceValue(
  name: string,
  { component, timing }: Scope,
): ((instance: Instance) => number | null) | null {
  if (!timing?.start || timing.component !== component) return null;
  const isTask = component[0] === 'vtodo';
  const hasStart = propertiesOf(component, 'dtstart').length > 0;
  if (name === 'dtstart' && hasStart) return (instance) => instance.utc;
  const isEnd = name === (isTask ? 'due' : 'dtend');
  return isEnd && timing.end ? (instance) => instance.end : null;
}

function propertyInRange(
  name: string,
  scope: Scope,
  range: Range,
  { zones }: Context,
): boolean {
  const valueOf = instanceValue(name, scope);
  if (valueOf) {
    return anyInstance(scope, range, NO_REACH, (instance) => {
      const utc = valueOf(instance);
      return utc !== null && isWithin(utc, range);
    });
  }
  if (!['completed', 'created', 'dtstamp', 'last-modified'].includes(name)) {
    return false;
  }
  const moment = momentOf(scope.component, name, zones);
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
  if (range && !propertyInRange(name, scope, toRange(range), context)) {
    return false;
  }
  // DTEND and DUE can follow from DURATION. There is no property to look at then.
  if (range && found.length === 0) return params.every(({ absent }) => absent);
  return found.some((property) =>
    (match === null ||
      matchesText(match, [valueText(property, 'icalendar')])) &&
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
  return scopes.some((scope) =>
    filter.props.every((prop) => matchesProperty(prop, scope, context)) &&
    filter.comps.every((comp) => matchesComponent(comp, scope, context)) &&
    (!filter.range || componentInRange(scope, toRange(filter.range)))
  );
}

/** Throws `Undecided` if the answer takes too many steps. */
export function calendarMatches(
  filter: CompFilter,
  calendar: Component,
  context: Context,
): boolean {
  const root: Scope = { component: ['', [], [calendar]] };
  return matchesComponent(filter, root, context);
}
