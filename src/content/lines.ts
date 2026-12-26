// The lines of iCalendar and vCard text: components, names, parameters and values as they are written.
//
// This reader is more tolerant than ical.js: an app may throw away an edit that is refused.
import { ContentError } from './limits.ts';

export type Property = {
  /** In lowercase, without the group. */
  name: string;
  /** In lowercase. `item1` in `item1.TEL`, or `null`. */
  group: string | null;
  /** Names in lowercase. A parameter that is given twice has the values of both. */
  params: Map<string, string[]>;
  /** With its escapes. */
  value: string;
  /** The whole line, not folded. */
  text: string;
};

export type Component = {
  /** In lowercase. */
  name: string;
  properties: Property[];
  components: Component[];
};

const MAX_DEPTH = 10;
const MAX_PARAMS = 1000;

/** XML answers cannot contain these, so one of them would break the answer for a whole calendar. */
function checkCharacters(text: string): void {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const isControl = code < 32 && code !== 9 && code !== 10 && code !== 13;
    if (isControl || code >= 0xfffe) {
      throw new ContentError('a control character');
    }
  }
  if (!text.isWellFormed()) throw new ContentError('half a character');
}

/** Joins folded lines and leaves out empty ones. */
export function* unfold(text: string): Generator<string> {
  let parts: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const isFolded = line.startsWith(' ') || line.startsWith('\t');
    if (isFolded && parts.length > 0) {
      parts.push(line.slice(1));
    } else if (line.trim() !== '') {
      if (parts.length > 0) yield parts.join('');
      parts = [line];
    }
  }
  if (parts.length > 0) yield parts.join('');
}

/** Where a character is, but not between double quotes. */
function* unquoted(text: string, wanted: string): Generator<number> {
  let isQuoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') isQuoted = !isQuoted;
    else if (!isQuoted && text[i] === wanted) yield i;
  }
}

function splitUnquoted(text: string, separator: string): string[] {
  if (!text.includes('"')) return text.split(separator);
  const parts = [];
  let start = 0;
  for (const index of unquoted(text, separator)) {
    parts.push(text.slice(start, index));
    start = index + 1;
  }
  return [...parts, text.slice(start)];
}

const PARAM_ESCAPES: Record<string, string> = {
  '^n': '\n',
  '^^': '^',
  "^'": '"',
};

/** RFC 6868. */
function readParamValue(text: string): string {
  return text.replaceAll('"', '')
    .replace(/\^[n^']/g, (escape) => PARAM_ESCAPES[escape]);
}

function writeParamValue(value: string): string {
  const text = value.replaceAll('^', '^^').replaceAll('\n', '^n')
    .replaceAll('"', "^'");
  return /[,:;]/.test(text) ? `"${text}"` : text;
}

function readParams(parts: string[]): Property['params'] {
  if (parts.length > MAX_PARAMS) throw new ContentError('too many parameters');
  const params: Property['params'] = new Map();
  for (const part of parts) {
    const equals = part.indexOf('=');
    // vCard 2.1 writes `TEL;HOME:` for `TEL;TYPE=HOME:`.
    const name = equals < 0 ? 'type' : part.slice(0, equals).toLowerCase();
    const text = part.slice(equals + 1);
    // Quotes do not keep a list of types together: RFC 6350, section 5.6.
    const values = name === 'type' ? text.split(',') : splitUnquoted(text, ',');
    const list = params.get(name) ?? [];
    for (const value of values) list.push(readParamValue(value));
    params.set(name, list);
  }
  return params;
}

/** Reads any line. One without a colon has an empty value. */
export function readLine(text: string): Property {
  // If a quote is never closed, the first colon ends the parameters.
  const quoted = text.includes('"') ? unquoted(text, ':').next().value : null;
  const colon = quoted ?? text.indexOf(':');
  const head = colon < 0 ? text : text.slice(0, colon);
  const [fullName, ...params] = splitUnquoted(head, ';');
  const dot = fullName.lastIndexOf('.');
  return {
    name: fullName.slice(dot + 1).trim().toLowerCase(),
    group: dot < 0 ? null : fullName.slice(0, dot).trim().toLowerCase(),
    params: readParams(params),
    value: colon < 0 ? '' : text.slice(colon + 1),
    text,
  };
}

/** A new line without a group. */
export function makeProperty(
  name: string,
  params: Property['params'],
  value: string,
): Property {
  const written = [...params].map(([param, values]) =>
    `;${param.toUpperCase()}=${values.map(writeParamValue).join(',')}`
  );
  const text = `${name.toUpperCase()}${written.join('')}:${value}`;
  return { name, group: null, params, value, text };
}

/** Reads the one component in the text. Throws `ContentError` if there is not exactly one that is complete. */
export function parseTree(text: string): Component {
  checkCharacters(text);
  const roots: Component[] = [];
  const open: Component[] = [];
  for (const line of unfold(text.replace(/^\ufeff/, ''))) {
    const [, word, rest] = /^\s*(BEGIN|END)\s*:(.*)$/i.exec(line) ?? [];
    const name = rest?.trim().toLowerCase();
    if (word?.toUpperCase() === 'BEGIN') {
      const component = { name, properties: [], components: [] };
      (open.at(-1)?.components ?? roots).push(component);
      open.push(component);
      if (open.length > MAX_DEPTH) throw new ContentError('nested too deeply');
    } else if (word) {
      if (open.pop()?.name !== name) {
        throw new ContentError('BEGIN and END do not match');
      }
    } else open.at(-1)?.properties.push(readLine(line));
  }
  if (open.length > 0) throw new ContentError('an END is missing');
  if (roots.length !== 1) throw new ContentError('not exactly one object');
  return roots[0];
}
