// One line per event: time, level, event, details. Never a name, a path, a password or content: callers
// give fixed words and numbers, and of an error only its kind is used.
import { LOG_LEVELS, type LogLevel } from './settings.ts';

export type Details = Record<string, string | number | boolean | null>;

export interface Log {
  /** Whatever the level is: without it, somebody could not go on. */
  always(event: string, details?: Details): void;
  error(event: string, details?: Details): void;
  warning(event: string, details?: Details): void;
  info(event: string, details?: Details): void;
  debug(event: string, details?: Details): void;
}

/** Kept from the start, because `divertConsole` changes `console`. */
const print = console.log;

export function createLog(
  level: LogLevel,
  write: (line: string) => void = print,
  now: () => Date = () => new Date(),
): Log {
  const line = (own: LogLevel) => (event: string, details: Details = {}) =>
    write(formatLine(now(), own, event, details));
  const at = (own: LogLevel) =>
    LOG_LEVELS.indexOf(own) > LOG_LEVELS.indexOf(level) ? () => {} : line(own);
  return {
    always: line('info'),
    error: at('error'),
    warning: at('warning'),
    info: at('info'),
    debug: at('debug'),
  };
}

export function formatLine(
  time: Date,
  level: LogLevel,
  event: string,
  details: Details,
): string {
  const pairs = Object.entries(details).map(([name, value]) =>
    `${name}=${quoted(String(value))}`
  );
  return [localTime(time), level, event, ...pairs].join(' ');
}

/** A value cannot begin a new line or look like another detail. */
function quoted(value: string): string {
  return /^[\w.:+/@-]+=*$/.test(value) ? value : JSON.stringify(value);
}

/** The time on the clock of this machine, with its distance from UTC. */
export function localTime(
  time: Date,
  offset: number = -time.getTimezoneOffset(),
): string {
  const local = new Date(time.getTime() + offset * 60_000).toISOString();
  const minutes = Math.abs(offset);
  const two = (value: number) => String(value).padStart(2, '0');
  const sign = offset < 0 ? '-' : '+';
  return `${local.slice(0, 19)}${sign}${two(Math.floor(minutes / 60))}:${
    two(minutes % 60)
  }`;
}

/** The kind of an error and its code. Its text can have a path or content in it. */
export function kindOf(error: unknown): Details {
  if (!(error instanceof Error)) return { error: 'unknown' };
  const { code } = error as { code?: unknown };
  return {
    error: error.name,
    ...(typeof code === 'string' && /^\w+$/.test(code) ? { code } : {}),
  };
}

/**
 * Libraries write to the console in their own words, sometimes with a whole error and its paths. Of a failure
 * only the kind goes to the log, and everything else is dropped.
 */
export function divertConsole(log: Log, target: Console = console): void {
  target.log = target.info = target.debug = () => {};
  target.warn = (...parts) => log.warning('internal', kindOfMessage(parts));
  target.error = (...parts) => log.error('internal', kindOfMessage(parts));
}

/** The name of the library or part, and the kind of error, if it is one of the words or in brackets at the end. */
export function kindOfMessage(parts: unknown[]): Details {
  const text = typeof parts[0] === 'string' ? parts[0] : '';
  const from = /^\[?([a-z]+)[\]:]/.exec(text)?.[1] ?? 'unknown';
  const error = parts.find((part) => part instanceof Error);
  if (error !== undefined) return { from, ...kindOf(error) };
  const named = /\((\w+)\)$/.exec(text)?.[1];
  return named === undefined ? { from } : { from, error: named };
}
