import { assertEquals } from '@std/assert';
import {
  createLog,
  divertConsole,
  formatLine,
  kindOf,
  localTime,
} from '#altay/program/log.ts';

const noon = new Date(Date.UTC(2026, 0, 2, 12, 0, 5));

Deno.test('the time is the one of the machine, with its distance from UTC', () => {
  assertEquals(localTime(noon, 0), '2026-01-02T12:00:05+00:00');
  assertEquals(localTime(noon, 330), '2026-01-02T17:30:05+05:30');
  assertEquals(localTime(noon, -780), '2026-01-01T23:00:05-13:00');
});

Deno.test('an event is one line, whatever is in its details', () => {
  const line = formatLine(noon, 'info', 'started', { port: 443, a: 'x\ny=1' });
  assertEquals(line.split(' ').slice(1), [
    'info',
    'started',
    'port=443',
    'a="x\\ny=1"',
  ]);
});

Deno.test('the level leaves out what is less important', () => {
  const lines: string[] = [];
  const log = createLog('warning', (line) => lines.push(line), () => noon);
  log.error('a');
  log.warning('b');
  log.info('c');
  log.debug('d');
  log.always('e');
  assertEquals(lines.map((line) => line.split(' ')[2]), ['a', 'b', 'e']);
});

Deno.test('of an error only its kind and code are told', () => {
  const error = Object.assign(new TypeError('/home/someone'), { code: 'EIO' });
  assertEquals(kindOf(error), { error: 'TypeError', code: 'EIO' });
  assertEquals(kindOf('a secret'), { error: 'unknown' });
});

Deno.test('what libraries print says only what kind of failure it is', () => {
  const lines: string[] = [];
  const log = createLog('debug', (line) => lines.push(line), () => noon);
  const target = { ...console };
  divertConsole(log, target);
  target.log('[router] 22 routes');
  target.error('[router] 500:', new RangeError('/home/someone/calendar'));
  target.error('dav: internal error (TypeError)');
  target.warn('something about Anna');
  assertEquals(lines.map((line) => line.split(' ').slice(1).join(' ')), [
    'error internal from=router error=RangeError',
    'error internal from=dav error=TypeError',
    'warning internal from=unknown',
  ]);
});
