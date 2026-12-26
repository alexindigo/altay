// One line per event: time, level, event, details. Never a name, a path, a password or content: callers
// give fixed words and numbers, and of an error only its kind is used.
import { LOG_LEVELS, type LogLevel } from './settings.ts';

export type Details = Record<string, string | number | boolean | null>;

export interface Log {
  error(event: string, details?: Details): void;
  warning(event: string, details?: Details): void;
  info(event: string, details?: Details): void;
  debug(event: string, details?: Details): void;
}

export function createLog(
  level: LogLevel,
  write: (line: string) => void = console.log,
  now: () => Date = () => new Date(),
): Log {
  const at = (own: LogLevel) =>
    LOG_LEVELS.indexOf(own) > LOG_LEVELS.indexOf(level)
      ? () => {}
      : (event: string, details: Details = {}) =>
        write(formatLine(now(), own, event, details));
  return {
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
  return /^[\w.:+/@-]+$/.test(value) ? value : JSON.stringify(value);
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
