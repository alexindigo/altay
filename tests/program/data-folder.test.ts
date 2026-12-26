import { assertEquals, assertThrows } from '@std/assert';
import { DataFolder } from '#altay/program/data-folder.ts';
import { StartError } from '#altay/program/start-error.ts';

function withFolder(work: (path: string) => void): void {
  const dir = Deno.makeTempDirSync();
  try {
    work(`${dir}/a/data`);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
}

function eventOf(work: () => unknown): string {
  return assertThrows(work, StartError).event;
}

Deno.test('a new data folder is only for its owner', () => {
  withFolder((path) => {
    using folder = DataFolder.open(path);
    assertEquals(folder.database, `${path}/altay.sqlite`);
    assertEquals(Deno.statSync(path).mode! & 0o777, 0o700);
  });
});

Deno.test('only one program at a time has the data folder', () => {
  withFolder((path) => {
    const first = DataFolder.open(path);
    assertEquals(eventOf(() => DataFolder.open(path)), 'data-folder-busy');
    first[Symbol.dispose]();
    DataFolder.open(path)[Symbol.dispose]();
  });
});

Deno.test('a folder that cannot be made is explained', () => {
  withFolder((path) => {
    Deno.mkdirSync(path, { recursive: true });
    const file = `${path}/file`;
    Deno.writeTextFileSync(file, '');
    assertEquals(eventOf(() => DataFolder.open(file)), 'data-folder');
  });
});
