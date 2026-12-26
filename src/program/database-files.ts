// The files of a database, as files. SQLite keeps two more beside each.

export function exists(path: string): boolean {
  try {
    Deno.lstatSync(path);
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
}

export function removeFile(path: string): void {
  if (exists(path)) Deno.removeSync(path);
}

export function removeDatabase(path: string): void {
  for (const end of ['', '-wal', '-shm']) removeFile(path + end);
}

/** Returns when the file, or the names in the folder, are on disk. */
export function flush(path: string): void {
  using file = Deno.openSync(path);
  file.syncSync();
}
