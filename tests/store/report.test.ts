import { assertEquals } from '@std/assert';
import { safely } from '#altay/store/report.ts';

Deno.test('a report that fails does not get in the way', () => {
  const told: unknown[] = [];
  const report = safely((error) => {
    told.push(error);
    throw new Error('the log is full');
  });
  report('one');
  report('two');
  assertEquals(told, ['one', 'two']);
  safely()('nobody listens');
});
