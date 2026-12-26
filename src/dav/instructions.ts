// `set` and `remove` in PROPPATCH, MKCALENDAR and MKCOL.
import type { CollectionType, Props } from '#altay/contract/revision.ts';
import { propstat } from './multistatus.ts';
import { APPLE, CALDAV, CARDDAV, DAV } from './names.ts';
import { isLive, propertyKey } from './properties.ts';
import { dataCondition } from './results.ts';
import { isTimezone } from './timezone.ts';
import { child, el, type Element, elements, isNamed, textOf } from './xml.ts';

export type Instruction = { set: boolean; prop: Element };

/** In document order, as RFC 4918, section 9.2, asks. */
export function readInstructions(root: Element): Instruction[] {
  return elements(root).flatMap((part) => {
    const set = isNamed(part, DAV, 'set');
    if (!set && !isNamed(part, DAV, 'remove')) return [];
    const prop = child(part, DAV, 'prop');
    return prop === null
      ? []
      : elements(prop).map((entry) => ({ set, prop: entry }));
  });
}

export type Outcome = { prop: Element; status: number; condition?: Element };
export type Change = Partial<Props>;
export type Plan = { change: Change; outcomes: Outcome[]; failed: boolean };

type Verdict = { change: Change } | { status: number; condition?: Element };

/** iOS makes a task list by itself and can send the key of its name instead of the name. */
const IOS_TASK_LIST = 'DEFAULT_TASK_CALENDAR_NAME';

function nameOf(sent: string): string {
  return sent === IOS_TASK_LIST ? 'Reminders' : sent;
}

/** What an app may set. `null` as text means `remove`, and as type a place that keeps nothing. */
function changeOf(
  type: CollectionType | null,
  { ns, name }: Element,
  text: string | null,
): Verdict | null {
  if (type === null) return null;
  const key = propertyKey(ns, name);
  if (key === propertyKey(DAV, 'displayname')) {
    return { change: { displayName: nameOf(text ?? '') } };
  }
  const description = type === 'calendar'
    ? propertyKey(CALDAV, 'calendar-description')
    : propertyKey(CARDDAV, 'addressbook-description');
  if (key === description) return { change: { description: text } };
  if (type !== 'calendar') return null;
  switch (key) {
    case propertyKey(APPLE, 'calendar-color'):
      return colorChange(text);
    case propertyKey(APPLE, 'calendar-order'):
      return orderChange(text);
    case propertyKey(CALDAV, 'calendar-timezone'):
      return text === null || isTimezone(text)
        ? { change: { timezone: text } }
        : { status: 403, condition: dataCondition('calendar', 'valid') };
    default:
      return null;
  }
}

/** `#RRGGBB`, or `#RRGGBBAA` from Apple apps. */
export function colorChange(text: string | null): Verdict {
  const color = text?.trim() || null;
  return color === null || /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)
    ? { change: { color } }
    : { status: 409 };
}

export function orderChange(text: string | null): Verdict {
  const order = text?.trim() || null;
  return order === null || /^-?\d{1,15}$/.test(order)
    ? { change: { order: order === null ? null : Number(order) } }
    : { status: 409 };
}

const COMPONENTS = ['VEVENT', 'VTODO', 'VJOURNAL'];

export function componentsChange(prop: Element): Verdict {
  const names = elements(prop)
    .filter((entry) => isNamed(entry, CALDAV, 'comp'))
    .map((entry) => (entry.attrs.name ?? '').toUpperCase());
  return names.length > 0 && names.every((name) => COMPONENTS.includes(name))
    ? { change: { components: [...new Set(names)] } }
    : { status: 409 };
}

/**
 * Sent by known apps when they create a calendar. Altay has no use for them and does not keep
 * them, but refusing them would refuse the calendar (RFC 5689, section 3).
 */
const NOT_KEPT = new Set(
  [
    'calendar-timezone-id',
    'schedule-calendar-transp',
    'calendar-free-busy-set',
    'default-alarm-vevent-date',
    'default-alarm-vevent-datetime',
    'default-alarm-vtodo-date',
    'default-alarm-vtodo-datetime',
  ].map((name) => propertyKey(CALDAV, name)),
);

function judge(
  type: CollectionType | null,
  { set, prop }: Instruction,
  creating: boolean,
): Verdict {
  if (creating) {
    // Checked before by the method itself.
    if (isNamed(prop, DAV, 'resourcetype')) return { change: {} };
    if (
      type === 'calendar' &&
      isNamed(prop, CALDAV, 'supported-calendar-component-set')
    ) return componentsChange(prop);
    if (NOT_KEPT.has(propertyKey(prop.ns, prop.name))) return { change: {} };
  }
  const verdict = changeOf(type, prop, set ? textOf(prop) : null);
  if (verdict !== null) return verdict;
  // RFC 4918, section 9.2: removing what does not exist is not an error.
  if (!set && !isLive(prop.ns, prop.name)) return { change: {} };
  return isLive(prop.ns, prop.name)
    ? { status: 403, condition: el(DAV, 'cannot-modify-protected-property') }
    : { status: 403 };
}

/** All or nothing: one failure makes the others fail with 424. */
export function planChange(
  type: CollectionType | null,
  instructions: Instruction[],
  creating: boolean,
): Plan {
  const change: Change = {};
  const outcomes = new Map<string, Outcome>();
  let failed = false;
  for (const instruction of instructions) {
    const { ns, name } = instruction.prop;
    const key = propertyKey(ns, name);
    const prop = el(ns, name);
    const verdict = judge(type, instruction, creating);
    if ('change' in verdict) {
      Object.assign(change, verdict.change);
      if (!outcomes.has(key)) outcomes.set(key, { prop, status: 200 });
    } else {
      failed = true;
      outcomes.set(key, { prop, ...verdict });
    }
  }
  const all = [...outcomes.values()];
  return { change, outcomes: failed ? withDependents(all) : all, failed };
}

export function withDependents(outcomes: Outcome[]): Outcome[] {
  return outcomes.map((entry) =>
    entry.status === 200 ? { ...entry, status: 424 } : entry
  );
}

/** One `propstat` for each different result. */
export function outcomePropstats(outcomes: Outcome[]): Element[] {
  const groups = new Map<string, Outcome[]>();
  for (const entry of outcomes) {
    const key = `${entry.status} ${entry.condition?.name ?? ''}`;
    groups.set(key, [...groups.get(key) ?? [], entry]);
  }
  return [...groups.values()].map((group) =>
    propstat(
      group[0].status,
      group.map((entry) => entry.prop),
      group[0].condition,
    )
  );
}
