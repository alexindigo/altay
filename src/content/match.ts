// Comparing text: collations, and the values of properties and parameters.
import type { ParamFilter, TextMatch } from '#altay/contract/content.ts';
import type { Property } from './lines.ts';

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

/** RFC 4791, section 9.7.3, and RFC 6352, section 10.5.2. */
export function matchesParam(filter: ParamFilter, property: Property): boolean {
  const values = property.params.get(filter.name.toLowerCase());
  if (filter.absent || !values) return filter.absent && !values;
  return filter.match === null || matchesText(filter.match, values);
}
