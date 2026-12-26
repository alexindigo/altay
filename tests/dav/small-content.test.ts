import { assertEquals } from '@std/assert';
import type { CompFilter } from '#altay/contract/content.ts';
import { event, task } from './samples.ts';
import { SmallContent } from './small-content.ts';

function find(body: string, comp: Partial<CompFilter>): boolean {
  const empty = { absent: false, range: null, props: [], comps: [] };
  return new SmallContent().matchesCalendar(body, {
    ...empty,
    name: 'VCALENDAR',
    comps: [{ ...empty, name: 'VEVENT', ...comp }],
  }, null);
}

Deno.test('the test content finds events that began before the range', () => {
  const body = event('a', '20260105T090000Z')
    .replace('SUMMARY', 'DTEND:20260105T110000Z\r\nSUMMARY');
  const at = (from: number, to: number) =>
    find(body, {
      range: {
        start: Date.UTC(2026, 0, 5, from),
        end: Date.UTC(2026, 0, 5, to),
      },
    });
  assertEquals([at(10, 12), at(8, 10), at(11, 12), at(7, 9)], [
    true,
    true,
    false,
    false,
  ]);
});

Deno.test('the test content looks at the properties of tasks without a date', () => {
  const body = task('a').replace(/DTSTART.*/, 'STATUS:COMPLETED');
  const status = { name: 'STATUS', range: null, match: null, params: [] };
  const comp = { name: 'VTODO', range: { start: 0, end: null } };
  assertEquals(
    find(body, { ...comp, props: [{ ...status, absent: true }] }),
    false,
  );
  assertEquals(
    find(body, { ...comp, props: [{ ...status, absent: false }] }),
    true,
  );
});
