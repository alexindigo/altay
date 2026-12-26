/** Runs `work` with the path of a database that does not exist yet, in a folder of its own. */
export async function withPath(
  work: (path: string, dir: string) => void | Promise<void>,
): Promise<void> {
  const dir = Deno.makeTempDirSync();
  try {
    await work(`${dir}/altay.sqlite`, dir);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
}

/** A disk with little space: SQLite refuses to grow the file, until `release` gives some back. */
export function pragma(
  db: { prepare: (sql: string) => { get: () => unknown } },
  text: string,
): number {
  const found = db.prepare(`PRAGMA ${text}`).get() as Record<string, number>;
  return Object.values(found)[0];
}
