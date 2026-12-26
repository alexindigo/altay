// The small part of TOML that the settings need: sections, texts and whole numbers. Everything else is a
// problem and not a guess.

export type Value = string | number;

export type Parsed = {
  /** By path, such as `https.port`. */
  values: Map<string, Value>;
  /** Without the text of the line: it may be a secret in the wrong place. */
  problems: string[];
};

const SECTION = /^\[\s*([a-z0-9]+)\s*\]$/;
const PAIR = /^([a-z0-9]+)\s*=\s*(.+)$/;
const QUOTED = /^("(?:[^"\\]|\\["\\])*"|'[^']*')\s*(?:#.*)?$/;
const NUMBER = /^(0|[1-9][0-9]{0,8})\s*(?:#.*)?$/;

export function parseToml(text: string): Parsed {
  const values = new Map<string, Value>();
  const problems: string[] = [];
  let section = '';
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    const heading = SECTION.exec(line.replace(/\]\s*#.*$/, ']'));
    if (heading !== null) {
      section = `${heading[1]}.`;
      return;
    }
    const pair = PAIR.exec(line);
    const value = pair && parseValue(pair[2]);
    if (pair === null || value === null) {
      problems.push(`line ${index + 1}: not a setting`);
      return;
    }
    const path = section + pair[1];
    if (values.has(path)) problems.push(`line ${index + 1}: ${path} again`);
    values.set(path, value);
  });
  return { values, problems };
}

function parseValue(text: string): Value | null {
  const quoted = QUOTED.exec(text)?.[1];
  if (quoted?.startsWith("'")) return quoted.slice(1, -1);
  if (quoted !== undefined) {
    return quoted.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  const number = NUMBER.exec(text)?.[1];
  return number === undefined ? null : Number(number);
}
