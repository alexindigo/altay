import { assertEquals, assertRejects } from '@std/assert';
import { onceFilled } from './processes.ts';

Deno.test('an empty text of a process is not taken for what it has', async () => {
  const never = new Promise(() => {});
  const reads = [['', ''], ['altay', ''], ['altay', 'PATH=/bin']];
  const read = () => Promise.resolve(reads.shift()!);
  assertEquals(await onceFilled(read, never), ['altay', 'PATH=/bin']);
  assertEquals(reads, []);
  await assertRejects(
    () => onceFilled(() => Promise.resolve(['', '']), Promise.resolve()),
    Error,
    'it ended',
  );
});
