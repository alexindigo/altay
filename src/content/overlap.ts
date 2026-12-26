// Whether something takes place in a time range: the tables of RFC 4791, section 9.9.
import { DAY } from './dates.ts';
import { ContentError } from './limits.ts';
import type { Component } from './lines.ts';
import { paramOf, propertyOf, valuesOf } from './tree.ts';
import type { Instance, Range, Reach } from './schedule.ts';
import type { Timing } from './timing.ts';
import {
  type Duration,
  readDuration,
  readWritten,
  roughLength,
} from './values.ts';
import { addDuration } from './zone.ts';

export function isWithin(utc: number, range: Range): boolean {
  return range.start <= utc && range.end > utc;
}

/** A date and time that must be in UTC, such as CREATED. `null` if it is missing. */
export function utcProperty(component: Component, name: string): number | null {
  const property = propertyOf(component, name);
  return property && readWritten(valuesOf(property)[0]).wall;
}

/** The end of an event or journal entry that gives none: one day later for a date without time. */
function defaultEnd({ start, utc }: Instance): number {
  return start.isDate ? start.zone.toUtc(start.wall + DAY) : utc;
}

function eventOverlaps(instance: Instance, timing: Timing, range: Range) {
  const start = instance.utc;
  const end = instance.end ?? defaultEnd(instance);
  // DTEND always ends the event before `end`. Other events can take no time at all.
  const hasLength = timing.end?.kind === 'moment' || end > start;
  return hasLength
    ? range.start < end && range.end > start
    : isWithin(start, range);
}

function taskOverlaps(instance: Instance, timing: Timing, range: Range) {
  const start = instance.utc;
  const end = instance.end;
  if (end === null) return isWithin(start, range);
  if (propertyOf(timing.component, 'dtstart') === null) {
    return range.start < end && range.end >= end;
  }
  const startsBefore = range.end > start || range.end >= end;
  return timing.end?.kind === 'duration'
    ? range.start <= end && startsBefore
    : (range.start < end || range.start <= start) && startsBefore;
}

function journalOverlaps(instance: Instance, range: Range) {
  return instance.start.isDate
    ? range.start < defaultEnd(instance) && range.end > instance.utc
    : isWithin(instance.utc, range);
}

/** For VEVENT, VTODO and VJOURNAL. */
export function instanceOverlaps(
  instance: Instance,
  timing: Timing,
  range: Range,
): boolean {
  switch (timing.component.name) {
    case 'vevent':
      return eventOverlaps(instance, timing, range);
    case 'vtodo':
      return taskOverlaps(instance, timing, range);
    case 'vjournal':
      return journalOverlaps(instance, range);
    default:
      return false;
  }
}

/** For a component without a start: only tasks can be in a range then. */
export function undatedOverlaps(component: Component, range: Range): boolean {
  if (component.name !== 'vtodo') return false;
  const created = utcProperty(component, 'created');
  const completed = utcProperty(component, 'completed');
  if (completed !== null) {
    const first = created ?? completed;
    return (range.start <= first || range.start <= completed) &&
      (range.end >= first || range.end >= completed);
  }
  return created === null || range.end > created;
}

/** What a VALARM says about when it goes off. */
export type Alarm = {
  trigger:
    | { kind: 'moment'; utc: number }
    | { kind: 'relative'; offset: Duration; toEnd: boolean };
  /** How often it goes off again, and how long after the time before. */
  repeats: number;
  pause: number;
};

/** Throws `ContentError` if it cannot be told when the alarm goes off. */
export function readAlarm(component: Component): Alarm {
  const property = propertyOf(component, 'trigger');
  if (!property) throw new ContentError('an alarm has no trigger');
  const again = readRepeats(component);
  const offset = readDuration(property.value.trim());
  if (offset) {
    const toEnd = paramOf(property, 'related')?.toUpperCase() === 'END';
    return { trigger: { kind: 'relative', offset, toEnd }, ...again };
  }
  const { wall: utc } = readWritten(property.value.trim());
  return { trigger: { kind: 'moment', utc }, ...again };
}

function readRepeats(component: Component): Pick<Alarm, 'repeats' | 'pause'> {
  const [count, length] = [
    propertyOf(component, 'repeat'),
    propertyOf(component, 'duration'),
  ];
  if (!count || !length) return { repeats: 0, pause: 0 };
  const pause = readDuration(length.value.trim());
  if (!pause || !/^\s*\d+\s*$/.test(count.value)) {
    throw new ContentError('the repeats of an alarm are not readable');
  }
  return {
    repeats: Number(count.value),
    pause: Math.max(0, roughLength(pause)),
  };
}

/** Whether one of the times an alarm goes off is in the range, if it first does at `utc`. */
export function alarmOverlaps(alarm: Alarm, utc: number, range: Range) {
  if (utc >= range.start || alarm.pause === 0) return isWithin(utc, range);
  const times = Math.ceil((range.start - utc) / alarm.pause);
  return times <= alarm.repeats && isWithin(utc + times * alarm.pause, range);
}

/** When a relative alarm of an instance first goes off. Without an end, the start counts. */
export function alarmTime(
  offset: Duration,
  toEnd: boolean,
  instance: Instance,
): number {
  const base = toEnd ? instance.end ?? defaultEnd(instance) : instance.utc;
  return addDuration(base, offset, instance.start.zone);
}

/** How far from its alarm an instance can be. The end of an instance is allowed for elsewhere. */
export function alarmReach({ trigger, repeats, pause }: Alarm): Reach {
  if (trigger.kind === 'moment') return { before: 0, after: 0 };
  const offset = roughLength(trigger.offset);
  return {
    before: Math.max(0, offset) + repeats * pause,
    after: Math.max(0, -offset),
  };
}
