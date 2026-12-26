// Comparing text: collations, and the values of properties and parameters.
import type { ParamFilter, TextMatch } from '#altay/contract/content.ts';
import type { Property } from './lines.ts';

function upperAscii(text: string): string {
  return text.replace(/[a-z]+/g, (letters) => letters.toUpperCase());
}

/** Letters with a titlecase form of their own: one sign for two letters, and Greek with an iota. */
const TITLE_LETTERS = '\u01c5\u01c8\u01cb\u01f2' +
  '\u1f88\u1f89\u1f8a\u1f8b\u1f8c\u1f8d\u1f8e\u1f8f' +
  '\u1f98\u1f99\u1f9a\u1f9b\u1f9c\u1f9d\u1f9e\u1f9f' +
  '\u1fa8\u1fa9\u1faa\u1fab\u1fac\u1fad\u1fae\u1faf' +
  '\u1fbc\u1fcc\u1ffc';

const TITLES = new Map(
  [...TITLE_LETTERS].flatMap((title): [string, string][] => [
    [title, title],
    [title.toLowerCase(), title],
    [title.toUpperCase(), title],
  ]),
);

/** The simple titlecase form of Unicode, which is one character. */
function titleOf(character: string): string {
  const title = TITLES.get(character);
  if (title) return title;
  // Georgian capitals are not used for titles.
  if (/[\u10d0-\u10ff]/.test(character)) return character;
  const upper = character.toUpperCase();
  // Characters that become several, such as the German sharp s, have no simple form.
  return [...upper].length === 1 ? upper : character;
}

/** RFC 5051: the titlecase form of each character, then taken apart into base and accents. */
function foldUnicode(text: string): string {
  return upperAscii(text.replace(/[\u0080-\u{10ffff}]/gu, titleOf))
    .normalize('NFKD');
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

/** RFC 4791, section 9.7.3, and RFC 6352, section 10.5.2. */
export function matchesParam(filter: ParamFilter, property: Property): boolean {
  const values = property.params.get(filter.name.toLowerCase());
  if (filter.absent || !values) return filter.absent && !values;
  return filter.match === null || matchesText(filter.match, values);
}
