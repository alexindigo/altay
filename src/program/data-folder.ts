// The one folder of a node. Only one program at a time may change what is in it.
import { join } from '@std/path';
import { StartError } from './start-error.ts';

export class DataFolder implements Disposable {
  readonly database: string;
  readonly #lock: Deno.FsFile;

  private constructor(readonly path: string, lock: Deno.FsFile) {
    this.database = databaseIn(path);
    this.#lock = lock;
  }

  /** Creates the folder for its owner only. An existing one keeps its rights. */
  static open(path: string): DataFolder {
    let lock: Deno.FsFile;
    try {
      Deno.mkdirSync(path, { recursive: true, mode: 0o700 });
      lock = Deno.openSync(join(path, 'altay.lock'), {
        write: true,
        create: true,
        mode: 0o600,
      });
    } catch {
      throw new StartError(
        'data-folder',
        'The data folder cannot be used. It must belong to the user that runs Altay (ALTAY_DATA).',
      );
    }
    if (!lock.tryLockSync(true)) {
      lock.close();
      throw new StartError(
        'data-folder-busy',
        'Another Altay is running with this data folder. Stop it first.',
      );
    }
    return new DataFolder(path, lock);
  }

  /** The system also does this when the process ends in any other way. */
  [Symbol.dispose](): void {
    this.#lock.close();
  }
}

export function databaseIn(folder: string): string {
  return join(folder, 'altay.sqlite');
}
