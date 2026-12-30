import { assertEquals } from '@std/assert';
import { LinkFailure } from '#altay/net/link-error.ts';
import {
  lengthOf,
  LinkLog,
  logPresence,
  logWake,
} from '#altay/program/link-log.ts';
import { createLog } from '#altay/program/log.ts';

const SILENT = 'a connection was made, but nothing came back on it';

function logged(since: number | null = null) {
  const lines: string[] = [];
  const log = createLog('info', (line) => lines.push(line.slice(26)));
  return { lines, link: new LinkLog(log, since) };
}

Deno.test('an outage is one line when it begins, with the reason, and one when it ends, with its length', () => {
  const { lines, link } = logged();
  link.note({ lastExchange: null, up: false, since: 0, cause: null });
  link.note({ lastExchange: null, up: true, since: 1_000, cause: null });
  link.note({ lastExchange: null, up: true, since: 1_000, cause: null });
  for (const waited of [15_000, 15_000, 30_000]) {
    const cause = { call: 'changes', waited, end: SILENT } as const;
    link.note({ lastExchange: null, up: false, since: 9_000, cause });
  }
  link.note({ lastExchange: null, up: true, since: 241_000, cause: null });
  assertEquals(lines, [
    'info link-up',
    `info link-down call=changes waited="15 s" end="${SILENT}"`,
    'info link-up after="3 min 52 s"',
  ]);
});

Deno.test('a visit where all went well is only told to whoever wants to know everything', () => {
  for (const [level, expected] of [['info', 1], ['debug', 4]] as const) {
    const lines: string[] = [];
    const link = new LinkLog(createLog(level, (line) => lines.push(line)));
    for (const lastExchange of [1, 1, 2, 3]) {
      link.note({ up: true, since: 1, cause: null, lastExchange });
    }
    assertEquals(lines.length, expected);
  }
});

Deno.test('a link that does not come up at the start says why', () => {
  const { lines, link } = logged();
  link.note({ lastExchange: null, up: false, since: 0, cause: null });
  const cause = {
    call: null,
    waited: 0,
    end: 'something failed at Home itself',
  };
  link.note({ lastExchange: null, up: false, since: 0, cause });
  link.note({ lastExchange: null, up: true, since: 60_000, cause: null });
  assertEquals(lines, [
    'info link-down end="something failed at Home itself"',
    'info link-up after="1 min"',
  ]);
});

Deno.test('a link that Home closes says so, and the one after it knows since when it was down', () => {
  const first = logged();
  first.link.note({ lastExchange: null, up: true, since: 0, cause: null });
  first.link.note({ lastExchange: null, up: false, since: 5_000, cause: null });
  assertEquals(first.lines, [
    'info link-up',
    'info link-down end="closed by Home"',
  ]);
  const next = logged(5_000);
  next.link.note({ lastExchange: null, up: true, since: 7_000, cause: null });
  assertEquals(next.lines, ['info link-up after="2 s"']);
});

Deno.test('a length in words', () => {
  const lengths = [
    0,
    999,
    1_000,
    14_990,
    59_400,
    60_000,
    232_000,
    3_600_000,
    90_061_000,
  ];
  assertEquals(lengths.map(lengthOf), [
    'less than 1 s',
    'less than 1 s',
    '1 s',
    '15 s',
    '59 s',
    '1 min',
    '3 min 52 s',
    '1 h',
    '25 h 1 min',
  ]);
});

Deno.test('the Facade says what did not come, and for how long', () => {
  const lines: string[] = [];
  const log = createLog('info', (line) => lines.push(line.slice(26)));
  logPresence(log, { isUp: true, away: null });
  logPresence(log, { isUp: false, silent: 90_000, hellos: 4 });
  logPresence(log, { isUp: true, away: 232_000 });
  logPresence(log, { isUp: false, silent: 90_000, hellos: 0 });
  assertEquals(lines, [
    'info link-up',
    'info link-down waited="1 min 30 s" end="Home said hello, but no other call came"',
    'info link-up after="3 min 52 s"',
    'info link-down waited="1 min 30 s" end="no call came from Home"',
  ]);
});

Deno.test('of the wake signal only that it stays away is told, unless somebody looks closely', () => {
  const told = (level: 'info' | 'debug') => {
    const lines: string[] = [];
    const log = createLog(level, (line) => lines.push(line));
    logWake(log, { state: 'open' });
    const error = new LinkFailure('unreachable', 'broken');
    logWake(log, { state: 'closed', error });
    logWake(log, { state: 'away' });
    return lines.map((line) => line.split(' ').slice(1).join(' '));
  };
  const away =
    'info wake-signal state=away end="checks did not get through beside it"';
  assertEquals(told('info'), [away]);
  assertEquals(told('debug'), [
    'debug wake-signal state=open',
    'debug wake-signal state=closed end="the connection broke"',
    away,
  ]);
});
