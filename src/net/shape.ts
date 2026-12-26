// Turns JSON of unknown shape into typed values. Fields that are not known are left out.

/** Returns the typed value or throws `BadShape`. */
export type Shape<T> = (value: unknown) => T;

export class BadShape extends Error {
  override name = 'BadShape';
  constructor() {
    super('unexpected shape'); // Says nothing about the value.
  }
}

function fail(): never {
  throw new BadShape();
}

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : fail();
}

export const object =
  <T extends object>(fields: { [K in keyof T]-?: Shape<T[K]> }): Shape<T> =>
  (value) => {
    const row = recordOf(value);
    const out = {} as T;
    for (const name in fields) {
      out[name] = fields[name](
        Object.hasOwn(row, name) ? row[name] : undefined,
      );
    }
    return out;
  };

export const list =
  <T>(item: Shape<T>, most = Infinity): Shape<T[]> => (value) =>
    Array.isArray(value) && value.length <= most ? value.map(item) : fail();

export const nullable = <T>(shape: Shape<T>): Shape<T | null> => (value) =>
  value === null ? null : shape(value);

export const text = (pattern: RegExp): Shape<string> => (value) =>
  typeof value === 'string' && pattern.test(value) ? value : fail();

export const oneOf = <T extends string>(...values: T[]): Shape<T> => (value) =>
  values.find((known) => known === value) ?? fail();

export const flag: Shape<boolean> = (value) =>
  typeof value === 'boolean' ? value : fail();

export const whole =
  (least: number, most = Number.MAX_SAFE_INTEGER): Shape<number> => (value) =>
    Number.isSafeInteger(value) && value as number >= least &&
      value as number <= most
      ? value as number
      : fail();

/** Not empty. Searches for a wrong character, which is cheap also for megabytes. */
export const base64: Shape<string> = (value) =>
  typeof value === 'string' && value.length > 0 && value.length % 4 === 0 &&
    !/[^A-Za-z0-9+/]/.test(value.replace(/={1,2}$/, ''))
    ? value
    : fail();

/** Objects told apart by their field `type`. */
export const tagged = <T extends { type: string }>(
  kinds: { [K in T['type']]: Shape<Extract<T, { type: K }>> },
): Shape<T> =>
(value) => {
  const { type } = recordOf(value);
  return typeof type === 'string' && Object.hasOwn(kinds, type)
    ? kinds[type as T['type']](value) as T
    : fail();
};
