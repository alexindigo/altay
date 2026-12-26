// Comparing text: collations, and the values of properties and parameters.
import type { ParamFilter, TextMatch } from '#altay/contract/content.ts';
import { type Property, writeProperty } from './tree.ts';

function upperAscii(text: string): string {
  return text.replace(/[a-z]+/g, (letters) => letters.toUpperCase());
}

/** RFC 5051: the simple uppercase form of each character, then taken apart into base and accents. */
function foldUnicode(text: string): string {
  const whole = text.toUpperCase();
  if (whole.length === text.length) return whole.normalize('NFKD');
  let folded = '';
  for (const character of text) {
    const upper = character.toUpperCase();
    // Characters that become several, such as the German sharp s, have no simple form.
    folded += [...upper].length === 1 ? upper : character;
  }
  return folded.normalize('NFKD');
}

const FOLD: Record<TextMatch['collation'], (text: string) => string> = {
  'i;octet': (text) => text,
  'i;ascii-casemap': upperAscii,
  'i;unicode-casemap': foldUnicode,
};

function compare(match: TextMatch, value: string): boolean {
  const fold = FOLD[match.collation];
  const [text, wanted] = [fold(value), fold(match.text)];
  switch (match.type) {
    case 'equals':
      return text === wanted;
    case 'contains':
      return text.includes(wanted);
    case 'starts-with':
      return text.startsWith(wanted);
    case 'ends-with':
      return text.endsWith(wanted);
  }
}

/** Whether one of the values matches, or none of them if the match is negated. */
export function matchesText(match: TextMatch, values: string[]): boolean {
  return values.some((value) => compare(match, value)) !== match.negate;
}

/** Types that ical.js keeps in another form than the one in the text. */
const CONVERTED = new Set([
  'binary',
  'boolean',
  'date',
  'date-and-or-time',
  'date-time',
  'duration',
  'float',
  'integer',
  'period',
  'recur',
  'time',
  'timestamp',
  'utc-offset',
]);

/** The value of a property as a person or an app would write it, without escapes. */
export function valueText(
  property: Property,
  format: 'icalendar' | 'vcard',
): string {
  const [name, , type, ...values] = property;
  if (CONVERTED.has(type)) {
    const plain: Property = [name, {}, type, ...values];
    const line = writeProperty(plain, format, true);
    return line.slice(line.indexOf(':') + 1);
  }
  const join = (value: unknown, separator: string): string =>
    Array.isArray(value)
      ? value.map((part) => join(part, ',')).join(separator)
      : String(value);
  return values.map((value) => join(value, ';')).join(',');
}

/** RFC 4791, section 9.7.3, and RFC 6352, section 10.5.2. */
export function matchesParam(filter: ParamFilter, property: Property): boolean {
  const name = filter.name.toLowerCase();
  // ical.js puts the group of a vCard property among its parameters.
  const isDefined = name !== 'group' && Object.hasOwn(property[1], name);
  if (filter.absent || !isDefined) return filter.absent && !isDefined;
  return filter.match === null ||
    matchesText(filter.match, [property[1][name]].flat().map(String));
}
