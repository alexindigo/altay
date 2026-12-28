// What people need to tell two versions of an event, a task or a contact apart. Pure functions.
import { Budget, ContentError, Undecided } from '#altay/content/limits.ts';
import {
  type Component,
  parseTree,
  type Property,
} from '#altay/content/lines.ts';
import {
  isBookkeeping,
  isSameContent,
  paramEssences,
} from '#altay/content/same.ts';
import {
  paramOf,
  propertiesOf,
  propertyOf,
  textOf,
} from '#altay/content/tree.ts';
import {
  readDuration,
  readWritten,
  writeWritten,
  type Written,
} from '#altay/content/values.ts';
import { DAY, HOUR, MINUTE } from '#altay/content/dates.ts';
import { Zones } from '#altay/content/timing.ts';
import { addDuration, UTC, type Zone } from '#altay/content/zone.ts';
import { ruleText } from './repeat-text.ts';
import type { DetailName, ItemContent, ItemKind, LocalTime } from './types.ts';

type Detail = ItemContent['details'][number];

const EMPTY: ItemContent = {
  title: null,
  start: null,
  end: null,
  place: null,
  details: [],
};

/** Text that cannot be read has no content, but is still a version that can be restored. */
export function contentOf(body: string): ItemContent {
  return readable(() => {
    const root = parseTree(body);
    if (root.name === 'vcard') return contactContent(root);
    const main = mainOf(root);
    return main === null ? EMPTY : calendarContent(main, root);
  }) ?? EMPTY;
}

/** The start of an event, or the due time of a task. */
export function timeOf(body: string): LocalTime | null {
  const { start, end } = contentOf(body);
  return kindOf(body) === 'task' ? end : start;
}

const KINDS: Record<string, ItemKind> = {
  vevent: 'event',
  vtodo: 'task',
  vjournal: 'note',
};

/** `null` when it cannot be read. */
export function kindOf(body: string): ItemKind | null {
  return readable(() => {
    const root = parseTree(body);
    if (root.name === 'vcard') return 'contact';
    const main = mainOf(root);
    return main && KINDS[main.name];
  });
}

function readable<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (error instanceof ContentError) return null;
    throw error;
  }
}

/** The whole series, not a changed day of it. */
function mainOf(root: Component): Component | null {
  const items = itemsOf(root);
  return items.find((item) => propertyOf(item, 'recurrence-id') === null) ??
    items[0] ?? null;
}

const itemsOf = (root: Component) =>
  root.components.filter(({ name }) =>
    ['vevent', 'vtodo', 'vjournal'].includes(name)
  );

const filled = (property: Property | null) =>
  (property === null ? '' : textOf(property).trim()) || null;

const valueOf = (component: Component, name: string) =>
  filled(propertyOf(component, name));

function calendarContent(main: Component, root: Component): ItemContent {
  const start = writtenOf(propertyOf(main, 'dtstart'));
  const due = main.name === 'vtodo' ? 'due' : 'dtend';
  const end = writtenOf(propertyOf(main, due)) ??
    afterDuration(start, propertyOf(main, 'duration'), root);
  const isEvent = main.name === 'vevent';
  return {
    title: valueOf(main, 'summary'),
    start: localTime(start),
    end: localTime(isEvent ? lastMoment(start, end) : end),
    place: valueOf(main, 'location'),
    details: [
      ...texts(main, 'notes', 'description'),
      ...details('repeats', propertiesOf(main, 'rrule').map(ruleText)),
      ...details('changed-dates', changedDates(main, root)),
      ...details(
        'reminder',
        main.components.filter(({ name }) => name === 'valarm').map(reminder),
      ),
      ...details('guests', propertiesOf(main, 'attendee').map(guest)),
      ...details('status', propertiesOf(main, 'status').map(statusText)),
      ...texts(main, 'link', 'url'),
    ],
  };
}

function contactContent(card: Component): ItemContent {
  const parts = (name: string) => propertiesOf(card, name).map(partsText);
  const [organization] = parts('org');
  const name = nameAsTitle(card);
  const title = valueOf(card, 'fn') ?? (name && partsText(name)) ??
    organization ?? valueOf(card, 'email');
  return {
    ...EMPTY,
    title: title || null,
    details: [
      ...texts(card, 'email', 'email'),
      ...texts(card, 'phone', 'tel'),
      ...details('address', parts('adr')),
      ...texts(card, 'birthday', 'bday'),
      ...details('organization', parts('org')),
      ...texts(card, 'link', 'url'),
      ...texts(card, 'notes', 'note'),
    ],
  };
}

/** The parts of a name, if they are the title: apps have to write `FN`, but not all do. */
function nameAsTitle(card: Component): Property | null {
  if (valueOf(card, 'fn') !== null) return null;
  return propertiesOf(card, 'n').find((name) => partsText(name) !== '') ?? null;
}

/** The parts are separated by semicolons. A backslash belongs to the character after it. */
function partsText(property: Property): string {
  return (property.value.match(/(?:\\.|[^;\\]|\\$)+/g) ?? [])
    .map((value) => textOf({ ...property, value }).trim())
    .filter((part) => part !== '').join(', ');
}

function details(name: DetailName, values: (string | null)[]): Detail[] {
  return values.flatMap((value) => value ? [{ name, value }] : []);
}

function texts(from: Component, name: DetailName, property: string): Detail[] {
  return details(name, propertiesOf(from, property).map(filled));
}

// Dates and times

type Local = Written & { zone: string | null };

/** `null` for one that cannot be read. */
function writtenOf(property: Property | null): Local | null {
  if (property === null) return null;
  return readable(() => {
    const written = readWritten(property.value.trim());
    const zone = written.isUtc ? 'UTC' : paramOf(property, 'tzid');
    return { ...written, zone: written.isDate ? null : zone };
  });
}

/** Days follow the clock on the wall, and hours are real ones, also when the clock changes in between. */
function afterDuration(
  start: Local | null,
  property: Property | null,
  root: Component,
): Local | null {
  const length = property && readDuration(property.value.trim());
  if (start === null || !length) return null;
  const zone = zoneOf(start, root);
  const end = addDuration(zone.toUtc(start.wall), length, zone);
  return { ...start, wall: zone.toWall(end) };
}

/** Without one, or with one that nobody knows, every day has 24 hours. */
function zoneOf({ zone, isUtc }: Local, root: Component): Zone {
  if (zone === null || isUtc) return UTC;
  try {
    const budget = new Budget();
    return new Zones(root, UTC, budget).find(zone);
  } catch (error) {
    if (error instanceof ContentError || error instanceof Undecided) return UTC;
    throw error;
  }
}

/** The end of whole days is the day after the last one, and a single day needs no end. */
function lastMoment(start: Local | null, end: Local | null): Local | null {
  if (!start?.isDate) return end;
  if (end === null) return start;
  return { ...end, wall: Math.max(start.wall, end.wall - DAY) };
}

function localTime(written: Local | null): LocalTime | null {
  if (written === null) return null;
  const [, year, month, day, hour, minute] =
    /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d))?/.exec(writeWritten(written))!;
  return {
    date: `${year}-${month}-${day}`,
    time: hour === undefined ? null : `${hour}:${minute}`,
    zone: written.zone,
  };
}

function momentText(written: Local | null): string | null {
  const time = localTime(written);
  if (time === null) return null;
  return [time.date, time.time, time.zone].filter(Boolean).join(' ');
}

// Details in words

function datesText(property: Property): string[] {
  return property.value.split(',')
    .map((value) => momentText(writtenOf({ ...property, value })) ?? '');
}

function changedDates(main: Component, root: Component): string[] {
  const dates = (name: string, word: string) =>
    propertiesOf(main, name).flatMap(datesText)
      .map((text) => text && `${text}: ${word}`);
  const changed = itemsOf(root).filter((item) => item !== main).map((item) => {
    const original = momentText(writtenOf(propertyOf(item, 'recurrence-id')));
    const now = momentText(writtenOf(propertyOf(item, 'dtstart')));
    const title = valueOf(item, 'summary');
    const news = [
      now === original ? null : now,
      title === valueOf(main, 'summary') ? null : title,
    ].filter(Boolean).join(', ');
    return original === null ? '' : `${original}: ${news || 'changed'}`;
  });
  return [
    ...dates('exdate', 'left out'),
    ...dates('rdate', 'added'),
    ...changed,
  ].filter((text) => text !== '').sort();
}

const count = (number: number, unit: string) =>
  `${number} ${unit}${number === 1 ? '' : 's'}`;

function reminder(alarm: Component): string | null {
  const trigger = propertyOf(alarm, 'trigger');
  if (trigger === null) return null;
  const length = readDuration(trigger.value.trim());
  if (length === null) return momentText(writtenOf(trigger));
  const isEnd = paramOf(trigger, 'related')?.toUpperCase() === 'END';
  const point = isEnd ? 'the end' : 'the start';
  const total = length.days * DAY + length.time;
  if (total === 0) return `at ${point}`;
  const size = Math.abs(total);
  const text = [
    [Math.floor(size / DAY), 'day'],
    [Math.floor(size / HOUR) % 24, 'hour'],
    [Math.floor(size / MINUTE) % 60, 'minute'],
    [Math.floor(size / 1000) % 60, 'second'],
  ].flatMap(([number, unit]) =>
    number === 0 ? [] : [count(number as number, unit as string)]
  ).join(' ');
  return `${text} ${total < 0 ? 'before' : 'after'} ${point}`;
}

const ANSWERS: Record<string, string> = {
  ACCEPTED: 'accepted',
  DECLINED: 'declined',
  TENTATIVE: 'maybe',
};

function guest(property: Property): string {
  const name = paramOf(property, 'cn')?.trim() ||
    property.value.trim().replace(/^mailto:/i, '');
  const answer = ANSWERS[paramOf(property, 'partstat')?.toUpperCase() ?? ''];
  return answer === undefined ? name : `${name} (${answer})`;
}

function statusText(property: Property): string {
  const text = textOf(property).trim().toLowerCase().replaceAll('-', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Everything else

type Words = (property: Property) => string | null;

const moment: Words = (property) => momentText(writtenOf(property));
const dates: Words = (property) => datesText(property).join(', ');

/** Of these only the first one is shown. */
const SHOWN_ONCE: Record<string, Words> = {
  summary: filled,
  location: filled,
  fn: filled,
  dtstart: moment,
  dtend: moment,
  due: moment,
  duration: filled,
};

/** Of these all are shown. */
const SHOWN: Record<string, Words> = {
  description: filled,
  rrule: ruleText,
  exdate: dates,
  rdate: dates,
  attendee: guest,
  status: statusText,
  url: filled,
  email: filled,
  tel: filled,
  bday: filled,
  note: filled,
  org: partsText,
  adr: partsText,
};

/** What people see of a property, or `null` when they see nothing of it. */
function wordsOf(owner: Component, property: Property): string | null {
  const { name } = property;
  const isFirst = propertyOf(owner, name) === property;
  if (name === 'n' && nameAsTitle(owner) === property) {
    return partsText(property);
  }
  const words = SHOWN[name] ?? (isFirst ? SHOWN_ONCE[name] : undefined);
  return words?.(property) || null;
}

/** What `changedDates` can say of a changed day besides its date. */
const SHOWN_OF_DAY = ['dtstart', 'summary'];

/**
 * The same for a property of a changed day, which has only one line. The empty text: the line leaves it out, because it
 * is as in the series.
 */
function wordsOfDay(
  day: Component,
  main: Component,
  property: Property,
): string | null {
  const original = momentText(writtenOf(propertyOf(day, 'recurrence-id')));
  const { name } = property;
  if (original === null || propertyOf(day, name) !== property) return null;
  if (name === 'recurrence-id') return original;
  if (!SHOWN_OF_DAY.includes(name)) return null;
  const isStart = name === 'dtstart';
  const words = isStart ? moment(property) : filled(property);
  const usual = isStart ? original : valueOf(main, name);
  return words === usual ? '' : words;
}

/**
 * Do two of them differ in something that `contentOf` does not show? That is a part that is not shown at all, or one that
 * reads the same in both and is written in another way, such as the same number as a home and as a work phone.
 */
export function hasOtherDifferences(bodies: readonly string[]): boolean {
  const all = bodies.map(hiddenIn);
  const words = new Set(all.flatMap((one) => [...one.keys()]));
  // Words that only one of them has are a difference that people see.
  const isHidden = [...words].some((key) =>
    new Set(all.flatMap((one) => one.get(key) ?? [])).size > 1
  );
  if (isHidden) return true;
  const alike = Map.groupBy(bodies, (body) => JSON.stringify(contentOf(body)));
  return [...alike.values()].some(([first, ...others]) =>
    others.some((other) => !isSameContent(first, other))
  );
}

/** By what people see: how that is written. Under the empty text is everything of which they see nothing. */
function hiddenIn(body: string): Map<string, string> {
  const found = new Map<string, string[]>([['', []]]);
  const add = (words: string | null, name: string, text: string) => {
    const key = words === null ? '' : `${name}: ${words}`;
    found.set(key, [...found.get(key) ?? [], text]);
  };
  const isReadable = readable(() => {
    const root = parseTree(body);
    const main = root.name === 'vcard' ? root : mainOf(root);
    for (const { path, component } of partsOf(root, main)) {
      const isMain = component === main;
      const isDay = main !== null && !isMain &&
        itemsOf(root).includes(component);
      for (const { property, text } of linesOf(component, path)) {
        const { name } = property;
        const words = isMain
          ? wordsOf(component, property)
          : isDay
          ? wordsOfDay(component, main, property)
          : null;
        // The title of the series is compared there, but not in which language it is here.
        const isUsual = isDay && words === '' && name === 'summary';
        const usual = { ...property, value: 'as in the series' };
        add(words, `${path} ${name}`, isUsual ? lineText(path, usual) : text);
      }
      if (!isDay) continue;
      // Its line reads as if this were as in the series.
      for (const name of SHOWN_OF_DAY) {
        if (propertyOf(component, name) === null) {
          add('', `${path} ${name}`, 'missing');
        }
      }
    }
    for (const alarm of main?.components ?? []) {
      if (alarm.name !== 'valarm') continue;
      const lines = partsOf(alarm).flatMap(({ path, component }) =>
        linesOf(component, path)
      );
      const text = lines.map(({ text }) => text).sort().join('\n');
      add(reminder(alarm), alarm.name, text);
    }
    return true;
  });
  if (!isReadable) add(null, '', body);
  return new Map(
    [...found].map(([key, texts]) => [key, texts.sort().join('\n')]),
  );
}

type Part = { path: string; component: Component };

/**
 * With everything inside, except time zones, which apps describe in different ways, and the reminders of `main`, which
 * are shown.
 */
function partsOf(
  component: Component,
  main: Component | null = null,
  path = '',
): Part[] {
  const at = `${path}/${component.name}${
    component === main ? '' : dateOf(component)
  }`;
  const inner = component.components.filter(({ name }) =>
    name !== 'vtimezone' && !(name === 'valarm' && component === main)
  );
  return [
    { path: at, component },
    ...inner.flatMap((one) => partsOf(one, main, at)),
  ];
}

/** Tells the changed days of a series apart, in whatever order they are. */
function dateOf(component: Component): string {
  const date = propertyOf(component, 'recurrence-id');
  if (date === null) return '';
  return `@${momentText(writtenOf(date)) ?? date.value}`;
}

function linesOf(component: Component, path: string) {
  return component.properties
    .filter((property) => !isBookkeeping(component.name, property))
    .map((property) => ({ property, text: lineText(path, property) }));
}

function lineText(path: string, { name, value, params }: Property): string {
  return JSON.stringify([path, name, paramEssences(params), value]);
}
