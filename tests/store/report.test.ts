import { assertEquals } from '@std/assert';
import { safely, watching } from '#altay/store/report.ts';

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

Deno.test('whoever watches does not get in the way, and their failure is reported', () => {
  const told: string[] = [];
  const reports: unknown[] = [];
  const failure = new Error('the page is gone');
  const tell = watching((news: string) => {
    told.push(news);
    if (news === 'one') throw failure;
  }, (error) => reports.push(error));
  tell('one');
  tell('two');
  assertEquals([told, reports], [['one', 'two'], [failure]]);
  watching()('nobody watches');
});
