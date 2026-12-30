// The settings of the program: the complete defaults, then the file of the operator, then the environment.
import { type Installation, INSTALLATIONS } from '#altay/admin/types.ts';
import { parseToml, type Value } from './toml.ts';

/** How Home hears of something new at the Facade: at once over a quiet connection, or only when it checks in. */
export const NOTIFY = ['stream', 'poll'] as const;
export type Notify = typeof NOTIFY[number];

export type Address = { bind: string; port: number };

export type Settings = {
  role: 'home' | 'facade';
  data: string;
  name: string;
  installation: Installation | '';
  https: Address & { certificate: string; key: string };
  http: Address;
  link: Address & { notify: Notify };
  log: { level: LogLevel };
};

export const LOG_LEVELS = ['error', 'warning', 'info', 'debug'] as const;
export type LogLevel = typeof LOG_LEVELS[number];

/** What is wrong with the settings, all at once. For the operator, with names but without values. */
export class SettingsError extends Error {
  override name = 'SettingsError';
  constructor(readonly problems: string[]) {
    super(problems.join('\n'));
  }
}

export const PREFIX = 'ALTAY_';
/** Names the file of the operator. Not a setting itself. */
export const FILE_VARIABLE = 'ALTAY_CONFIG';
export const FILE = 'altay.toml';

/** `null` when the value is right, otherwise what it has to be. */
type Check = (value: Value) => string | null;

const NAME =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

const text: Check = (value) =>
  typeof value === 'string' ? null : 'must be a text';
const filled: Check = (value) =>
  typeof value === 'string' && value !== '' ? null : 'must not be empty';
const port: Check = (value) =>
  typeof value === 'number' && value <= 65535
    ? null
    : 'must be a number from 0 to 65535';
const oneOf = (words: readonly string[]): Check => (value) =>
  words.includes(String(value))
    ? null
    : `must be one of: ${words.filter(Boolean).join(', ')}`;
const hostname: Check = (value) =>
  value === '' || typeof value === 'string' && NAME.test(value)
    ? null
    : 'must be a name such as sync.example.com, in lower case';

/** Every setting there is. The values are in `defaults/altay.toml`. */
const CHECKS: Record<string, Check> = {
  'role': oneOf(['home', 'facade']),
  'data': filled,
  'name': hostname,
  'installation': oneOf(['', ...INSTALLATIONS]),
  'https.bind': filled,
  'https.port': port,
  'https.certificate': text,
  'https.key': text,
  'http.bind': filled,
  'http.port': port,
  'link.bind': filled,
  'link.port': port,
  'link.notify': oneOf(NOTIFY),
  'log.level': oneOf(LOG_LEVELS),
};

export function variableOf(path: string): string {
  return PREFIX + path.replaceAll('.', '_').toUpperCase();
}

/** Later sources win. Throws `SettingsError` with everything that is wrong. */
export function readSettings(sources: {
  defaults: string;
  file: string | null;
  environment: Record<string, string>;
}): Settings {
  const problems: string[] = [];
  const merged = new Map<string, Value>();
  const layers = [['defaults', sources.defaults], [FILE, sources.file ?? '']];
  for (const [name, content] of layers) {
    const parsed = parseToml(content);
    problems.push(...parsed.problems.map((problem) => `${name}, ${problem}`));
    for (const [path, value] of parsed.values) {
      if (path in CHECKS) merged.set(path, value);
      else problems.push(`${name}: there is no setting ${path}`);
    }
  }
  const byVariable = new Map(
    Object.keys(CHECKS).map((path) => [variableOf(path), path]),
  );
  for (const [variable, value] of Object.entries(sources.environment)) {
    if (!variable.startsWith(PREFIX) || variable === FILE_VARIABLE) continue;
    const path = byVariable.get(variable);
    if (path === undefined) problems.push(`there is no setting ${variable}`);
    else merged.set(path, fromEnvironment(path, value));
  }
  for (const [path, check] of Object.entries(CHECKS)) {
    const value = merged.get(path);
    const wrong = value === undefined ? 'is missing' : check(value);
    if (wrong) problems.push(`${path} (${variableOf(path)}) ${wrong}`);
  }
  if (problems.length > 0) throw new SettingsError(problems);
  const settings = nest(merged) as Settings;
  const conflicts = conflictsIn(settings);
  if (conflicts.length > 0) throw new SettingsError(conflicts);
  return settings;
}

function fromEnvironment(path: string, value: string): Value {
  const isNumber = CHECKS[path] === port && /^[0-9]{1,9}$/.test(value);
  return isNumber ? Number(value) : value;
}

/** Settings that are right alone, but not together. */
function conflictsIn({ role, name, https }: Settings): string[] {
  const problems: string[] = [];
  if ((https.certificate === '') !== (https.key === '')) {
    problems.push('https.certificate and https.key belong together');
  }
  if (role === 'facade' && https.certificate !== '') {
    problems.push('a Facade gets its certificate itself: no https.certificate');
  }
  if (role === 'facade' && name === '') {
    problems.push('a Facade needs its public name (ALTAY_NAME)');
  }
  return problems;
}

function nest(values: Map<string, Value>): unknown {
  const result: Record<string, Value | Record<string, Value>> = {};
  for (const [path, value] of values) {
    const [first, second] = path.split('.');
    if (second === undefined) result[first] = value;
    else ((result[first] ??= {}) as Record<string, Value>)[second] = value;
  }
  return result;
}

const DEFAULTS = new URL('../../defaults/altay.toml', import.meta.url);

/** A file that the operator names must exist. The usual one does not have to. */
export async function loadSettings(
  environment: Record<string, string> = Deno.env.toObject(),
): Promise<Settings> {
  const named = environment[FILE_VARIABLE];
  let file: string | null = null;
  try {
    file = await Deno.readTextFile(named ?? FILE);
  } catch (error) {
    if (named !== undefined || !(error instanceof Deno.errors.NotFound)) {
      throw new SettingsError([
        `the settings file cannot be read (${FILE_VARIABLE})`,
      ]);
    }
  }
  const defaults = await Deno.readTextFile(DEFAULTS);
  return readSettings({ defaults, file, environment });
}
