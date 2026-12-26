import { assertEquals } from '@std/assert';
import { inspectText } from '#altay/content/inspect.ts';
import { BERLIN, calendar, card, component, event, lines } from './text.ts';

const START = 'DTSTART:20260105T090000Z';

function reason(body: string, type = ''): string {
  const result = inspectText(type, body);
  return result.kind === 'invalid' ? result.reason : 'ok';
}

Deno.test('one event, task, journal entry or contact is accepted', () => {
  for (const name of ['VEVENT', 'VTODO', 'VJOURNAL']) {
    const body = calendar(...BERLIN, ...component(name, START));
    for (const text of [body, body.replaceAll('\r\n', '\n')]) {
      assertEquals(inspectText('text/calendar; charset=utf-8', text), {
        kind: 'ok',
        type: 'calendar',
        uid: 'one@altay.test',
        component: name,
      });
    }
  }
  for (const version of ['3.0', '4.0']) {
    const body = card('UID:urn:uuid:1', 'FN:Mira Holm')
      .replace('VERSION:3.0', `VERSION:${version}`);
    for (const type of ['text/vcard', 'text/x-vcard', 'text/directory', '']) {
      assertEquals(inspectText(type, body), {
        kind: 'ok',
        type: 'contacts',
        uid: 'urn:uuid:1',
        component: 'VCARD',
      });
    }
  }
});

Deno.test('changed instances with the same UID are one item, also without the repeat rule', () => {
  const master = component('VEVENT', START, 'RRULE:FREQ=DAILY');
  const changed = component('VEVENT', START, 'RECURRENCE-ID:20260106T090000Z');
  assertEquals(reason(calendar(...master, ...changed, ...changed)), 'ok');
  assertEquals(reason(calendar(...changed)), 'ok');
});

Deno.test('a UID can be long, folded and not ASCII', () => {
  const body = card('UID:Zo\u00eb-', ` ${'x'.repeat(300)}`);
  const result = inspectText('text/vcard', body);
  assertEquals(
    result.kind === 'ok' && result.uid,
    `Zo\u00eb-${'x'.repeat(300)}`,
  );
});

Deno.test('a contact with a blank UID has no UID', () => {
  for (const list of [[], ['UID:'], ['UID:   '], ['UID:\\n\t']]) {
    const result = inspectText('text/vcard', card('FN:Mira Holm', ...list));
    assertEquals(result.kind === 'ok' && result.uid, null);
  }
});

Deno.test('a calendar item with a blank UID is invalid', () => {
  for (const uid of ['UID:', 'UID:   ', 'UID:\\n\t', 'X-UID:one']) {
    const body = event(START).replace('UID:one@altay.test', uid);
    assertEquals(reason(body), 'a component has no UID');
  }
});

Deno.test('other shapes are invalid', () => {
  const one = component('VEVENT', START);
  const other = one.map((line) => line.replace('one@', 'two@'));
  assertEquals(reason(calendar(...one, ...other)), 'more than one UID');
  assertEquals(reason(event(START, 'UID:two')), 'more than one UID');
  assertEquals(reason(card('UID:a', 'UID:b')), 'more than one UID');
  assertEquals(
    reason(calendar(...one, ...component('VTODO'))),
    'components of different types',
  );
  assertEquals(reason(calendar()), 'no component');
  assertEquals(reason(calendar(...BERLIN)), 'no component');
  assertEquals(
    reason(calendar(...component('VFREEBUSY'))),
    'unsupported component',
  );
  assertEquals(
    reason(calendar('METHOD:REQUEST', ...one)),
    'a METHOD is only for messages',
  );
  assertEquals(reason(event()), 'an event has no start');
  assertEquals(reason(card() + card()), 'not exactly one object');
  assertEquals(
    reason(lines('BEGIN:VEVENT', 'END:VEVENT')),
    'neither a calendar nor a contact',
  );
  assertEquals(
    reason(card().replace('3.0', '2.1')),
    'not vCard 3.0 or 4.0',
  );
});

Deno.test('dates, durations and rules that are not readable are invalid', () => {
  for (
    const list of [
      ['DTSTART:soon'],
      ['DTSTART:20260230T090000Z'],
      [START, START],
      [START, 'DTEND:later'],
      [START, 'DURATION:long'],
      [START, 'RRULE:INTERVAL=2'],
      [START, 'RRULE:FREQ=DAILY;UNTIL=never'],
      [START, 'RRULE:FREQ=DAILY;BYMONTH=13'],
      [START, 'EXDATE:20260106T990000Z'],
      [START, 'RDATE:x'],
      [START, 'RECURRENCE-ID:x'],
    ]
  ) {
    assertEquals(inspectText('', event(...list)).kind, 'invalid', list.join());
  }
});

Deno.test('small mistakes that real apps make are accepted', () => {
  for (
    const list of [
      [START, 'EXDATE:', 'RDATE:'],
      ['DTSTART:20260105'],
      ['DTSTART;TZID=Nowhere:20260105T090000'],
      [START, 'DTEND:20260105T080000Z'],
      [START, 'X-NOTE;X-PLACE="a:b;c":text', ''],
    ]
  ) assertEquals(reason(event(...list)), 'ok', list.join());
});

Deno.test('the content type and the text have to agree', () => {
  assertEquals(
    reason(event(START), 'text/vcard'),
    'not what the content type says',
  );
  assertEquals(
    reason(event(START), 'application/json'),
    'unsupported content type',
  );
  assertEquals(
    reason(event(START), 'constructor'),
    'unsupported content type',
  );
});
