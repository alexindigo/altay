// The text as a tree of components and properties, in the jCal form of ical.js (RFC 7265).
import ICAL from 'ical.js';
import { ContentError } from './limits.ts';

/** Name in lowercase, parameters, value type, and one or more values. */
export type Property = [
  name: string,
  params: Record<string, string | string[]>,
  type: string,
  ...values: unknown[],
];
/** Name in lowercase, properties, components inside. */
export type Component = [
  name: string,
  properties: Property[],
  components: Component[],
];

const MAX_DEPTH = 10;

/** ical.js looks through the rest of the line for every parameter, which takes minutes for a huge line. */
const MAX_PARAMS = 1000;

/** Neither iCalendar nor vCard allow these, and XML answers cannot contain them. */
function isForbidden(code: number): boolean {
  const isControl = code < 32 && code !== 9 && code !== 10 && code !== 13;
  return isControl || code >= 0xfffe;
}

/** Refuses forbidden characters, and lines with too many parameters. */
function checkCharacters(text: string): void {
  let params = 0;
  let isQuoted = false;
  let isValue = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isForbidden(code)) throw new ContentError('a control character');
    const character = text[i];
    if (character === '\n') {
      const isFolded = text[i + 1] === ' ' || text[i + 1] === '\t';
      if (isFolded) continue;
      params = 0;
      isQuoted = false;
      isValue = false;
    } else if (isValue) continue;
    else if (character === '"') isQuoted = !isQuoted;
    else if (isQuoted) continue;
    else if (character === ':') isValue = true;
    else if (character === ';' && ++params > MAX_PARAMS) {
      throw new ContentError('too many parameters');
    }
  }
}

/** ical.js does not check that each END has the name of its BEGIN. */
function checkNesting(text: string): void {
  const open: string[] = [];
  let roots = 0;
  let last = 0;
  for (const match of text.matchAll(/^(BEGIN|END):(.*)$/gim)) {
    const name = match[2].trim().toUpperCase();
    if (match[1].toUpperCase() === 'BEGIN') {
      if (open.length === 0) roots++;
      open.push(name);
      if (open.length > MAX_DEPTH) throw new ContentError('nested too deeply');
    } else if (open.pop() !== name) {
      throw new ContentError('BEGIN and END do not match');
    }
    last = match.index + match[0].length;
  }
  if (open.length > 0) throw new ContentError('an END is missing');
  if (roots !== 1) throw new ContentError('not exactly one object');
  if (text.slice(last).trim() !== '') {
    throw new ContentError('text after the end');
  }
}

/** Reads one iCalendar object or one vCard. Throws `ContentError` for anything else. */
export function parseTree(text: string): Component {
  const clean = text.startsWith('\ufeff') ? text.slice(1) : text;
  checkCharacters(clean);
  checkNesting(clean);
  try {
    return ICAL.parse(clean) as unknown as Component;
  } catch {
    // The message of ical.js quotes the text, so it is not passed on.
    throw new ContentError('a line is not readable');
  }
}

type Format = 'icalendar' | 'vcard';

/** ical.js cannot write a value that does not fit its type. */
function whenWritable(write: () => string): string {
  try {
    return write();
  } catch {
    throw new ContentError('a value is not writable');
  }
}

export function writeComponent(component: Component): string {
  return whenWritable(() =>
    ICAL.stringify.component(component, ICAL.design.icalendar)
  );
}

/** One line, folded unless `isWhole`. */
export function writeProperty(
  property: Property,
  format: Format,
  isWhole: boolean,
): string {
  return whenWritable(() =>
    ICAL.stringify.property(property, ICAL.design[format], isWhole)
  );
}

export function propertiesOf(component: Component, name: string): Property[] {
  return component[1].filter((property) => property[0] === name);
}

export function propertyOf(
  component: Component,
  name: string,
): Property | null {
  return component[1].find((property) => property[0] === name) ?? null;
}

/** One value of a parameter, or `null`. */
export function paramOf(property: Property, name: string): string | null {
  const value = Object.hasOwn(property[1], name) ? property[1][name] : null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

/** The UIDs of a component, without repeats. A blank UID is no UID. */
export function uidsOf(component: Component): string[] {
  const uids = propertiesOf(component, 'uid').map((uid) => String(uid[3]));
  return [...new Set(uids.filter((uid) => uid.trim() !== ''))];
}
