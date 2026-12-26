import { assertEquals } from '@std/assert';
import {
  colorChange,
  componentsChange,
  orderChange,
  planChange,
  readInstructions,
} from '#altay/dav/instructions.ts';
import { isTimezone } from '#altay/dav/timezone.ts';
import { parseXml } from '#altay/dav/xml.ts';
import { xml } from './samples.ts';
import { ZONE } from './zone.ts';

function plan(inner: string, creating = false) {
  const root = parseXml(xml('D:propertyupdate', inner));
  return planChange('calendar', readInstructions(root), creating);
}

Deno.test('time zones', () => {
  assertEquals(isTimezone(ZONE), true);
  assertEquals(isTimezone(ZONE.replaceAll('\r\n', '\n')), true);
  assertEquals(isTimezone(ZONE.replace('Vienna', 'Vie\r\n nna')), true);
  const zone = ZONE.slice(
    ZONE.indexOf('BEGIN:VTIME'),
    ZONE.indexOf('END:VCAL'),
  );
  const rule = ZONE.slice(
    ZONE.indexOf('BEGIN:STANDARD'),
    ZONE.indexOf('END:VTIMEZONE'),
  );
  assertEquals(isTimezone(ZONE.replace(rule, rule + rule)), true);
  for (
    const text of [
      '',
      'Europe/Vienna',
      zone,
      ZONE.replace(zone, ''),
      ZONE.replace(zone, zone + zone),
      ZONE.replaceAll('VTIMEZONE', 'VEVENT'),
      ZONE.replace('END:STANDARD\r\n', ''),
      ZONE.replace('TZID:Europe/Vienna\r\n', ''),
      ZONE.replace('DTSTART:19701025T030000\r\n', ''),
      ZONE.replace('TZOFFSETFROM:+0200\r\n', ''),
      ZONE.replace('TZOFFSETTO:+0100\r\n', ''),
      // Below something that does not belong there, and inside itself.
      ZONE.replace('BEGIN:STANDARD', 'BEGIN:VEVENT\r\nBEGIN:STANDARD')
        .replace('END:STANDARD', 'END:STANDARD\r\nEND:VEVENT'),
      ZONE.replace(rule, rule.replace('END:', `${rule}END:`)),
    ]
  ) assertEquals(isTimezone(text), false, text);
});

Deno.test('colors and order', () => {
  assertEquals(colorChange(' #ff2968FF\n'), { change: { color: '#ff2968FF' } });
  assertEquals(colorChange(null), { change: { color: null } });
  assertEquals(colorChange('red'), { status: 409 });
  assertEquals(orderChange(' 7 '), { change: { order: 7 } });
  assertEquals(orderChange(''), { change: { order: null } });
  assertEquals(orderChange('x'), { status: 409 });
});

Deno.test('component sets', () => {
  const set = (inner: string) => componentsChange(parseXml(xml('C:x', inner)));
  assertEquals(set('<C:comp name="VEVENT"/><C:comp name="vtodo"/>'), {
    change: { components: ['VEVENT', 'VTODO'] },
  });
  assertEquals(set(''), { status: 409 });
  assertEquals(set('<C:comp name="VFREEBUSY"/>'), { status: 409 });
});

Deno.test('one failure makes the others fail', () => {
  const { failed, outcomes } = plan(
    '<D:set><D:prop><D:displayname>A</D:displayname></D:prop></D:set>' +
      '<D:set><D:prop><D:getetag>x</D:getetag><S:other/></D:prop></D:set>',
  );
  assertEquals(failed, true);
  assertEquals(
    outcomes.map(({ prop, status, condition }) => [
      prop.name,
      status,
      condition?.name,
    ]),
    [
      ['displayname', 424, undefined],
      ['getetag', 403, 'cannot-modify-protected-property'],
      ['other', 403, undefined],
    ],
  );
});

Deno.test('instructions run in order, and remove empties', () => {
  const { failed, change } = plan(
    '<D:set><D:prop><I:calendar-order>1</I:calendar-order>' +
      '<I:calendar-color symbolic-color="red">#FF0000</I:calendar-color>' +
      '</D:prop></D:set>' +
      '<D:remove><D:prop><I:calendar-order/><S:unknown/></D:prop></D:remove>',
  );
  assertEquals(failed, false);
  assertEquals(change, { order: null, color: '#FF0000' });
});

Deno.test('a new calendar is not refused for what is not kept', () => {
  const inner =
    '<D:set><D:prop><C:calendar-timezone-id>UTC</C:calendar-timezone-id>' +
    '<C:schedule-calendar-transp><C:opaque/></C:schedule-calendar-transp>' +
    '</D:prop></D:set>';
  assertEquals(plan(inner, true).failed, false);
  assertEquals(plan(inner, false).failed, true);
});
