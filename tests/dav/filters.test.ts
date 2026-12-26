import { assertEquals, assertThrows } from '@std/assert';
import {
  parseTimeRange,
  parseUtc,
  readCalendarFilter,
  readContactFilter,
} from '#altay/dav/filters.ts';
import { DavError } from '#altay/dav/http.ts';
import { el, elements, parseXml, withAttrs } from '#altay/dav/xml.ts';
import { xml } from './samples.ts';

function calendarFilter(inner: string) {
  return readCalendarFilter(
    parseXml(xml('C:calendar-query', `<C:filter>${inner}</C:filter>`)),
  );
}

function refusal(inner: string): [number, string | undefined] {
  const error = assertThrows(() => calendarFilter(inner), DavError);
  return [error.status, error.condition?.name];
}

Deno.test('UTC times', () => {
  assertEquals(parseUtc('20260105T100000Z'), Date.UTC(2026, 0, 5, 10));
  assertEquals(
    parseUtc('00990101T000000Z'),
    Date.parse('0099-01-01T00:00:00Z'),
  );
  assertEquals(parseUtc('20161231T235960Z'), Date.UTC(2017, 0, 1));
  for (
    const text of [
      '20260105',
      '20260105T100000',
      '20260230T100000Z',
      '20260105T250000Z',
      '',
    ]
  ) assertEquals(parseUtc(text), null, text);
});

Deno.test('time ranges may be open at one end', () => {
  const range = (attrs: Record<string, string>) =>
    parseTimeRange(withAttrs(el('', 'time-range'), attrs));
  const [start, end] = ['20260101T000000Z', '20260201T000000Z'];
  assertEquals(range({ start })?.end, null);
  assertEquals(range({ end })?.start, null);
  assertEquals(range({ start, end })?.end, Date.UTC(2026, 1, 1));
  assertEquals(range({}), null);
  assertEquals(range({ start: end, end: start }), null);
  assertEquals(range({ start: 'x', end }), null);
});

Deno.test('a calendar filter with everything', () => {
  assertEquals(
    calendarFilter(
      '<C:comp-filter name="VCALENDAR"><C:comp-filter name="vevent">' +
        '<C:time-range start="20260101T000000Z"/>' +
        '<C:prop-filter name="ATTENDEE"><C:text-match negate-condition="yes" ' +
        'collation="i;octet">x</C:text-match><C:param-filter name="PARTSTAT">' +
        '<C:text-match>NEEDS</C:text-match></C:param-filter></C:prop-filter>' +
        '<C:prop-filter name="X-A"><C:is-not-defined/></C:prop-filter>' +
        '</C:comp-filter></C:comp-filter>',
    ),
    {
      name: 'VCALENDAR',
      absent: false,
      range: null,
      props: [],
      comps: [{
        name: 'VEVENT',
        absent: false,
        range: { start: Date.UTC(2026, 0, 1), end: null },
        props: [{
          name: 'ATTENDEE',
          absent: false,
          range: null,
          match: {
            text: 'x',
            negate: true,
            collation: 'i;octet',
            type: 'contains',
          },
          params: [{
            name: 'PARTSTAT',
            absent: false,
            match: {
              text: 'NEEDS',
              negate: false,
              collation: 'i;ascii-casemap',
              type: 'contains',
            },
          }],
        }, { name: 'X-A', absent: true, range: null, match: null, params: [] }],
        comps: [],
      }],
    },
  );
});

Deno.test('calendar filters that make no sense', () => {
  const inside = (text: string) =>
    `<C:comp-filter name="VCALENDAR">${text}</C:comp-filter>`;
  const valid: [number, string] = [403, 'valid-filter'];
  assertEquals(refusal(''), valid);
  assertEquals(refusal('<C:comp-filter name="VEVENT"/>'), valid);
  assertEquals(refusal('<C:comp-filter/>'), valid);
  assertEquals(
    refusal(
      inside(
        '<C:comp-filter name="VTODO"><C:comp-filter name="VEVENT"/></C:comp-filter>',
      ),
    ),
    valid,
  );
  assertEquals(
    refusal(
      inside(
        '<C:prop-filter name="SUMMARY"><C:time-range start="20260101T000000Z"/></C:prop-filter>',
      ),
    ),
    valid,
  );
  assertEquals(
    refusal(
      inside(
        '<C:comp-filter name="VEVENT"><C:time-range start="2026"/></C:comp-filter>',
      ),
    ),
    valid,
  );
  assertEquals(
    refusal(
      inside(
        '<C:prop-filter name="UID"><C:text-match collation="i;x">a</C:text-match></C:prop-filter>',
      ),
    ),
    [403, 'supported-collation'],
  );
});

Deno.test('a contact filter', () => {
  const root = parseXml(xml(
    'A:addressbook-query',
    '<A:filter test="allof"><A:prop-filter name="fn" test="allof">' +
      '<A:text-match match-type="starts-with">a</A:text-match>' +
      '<A:text-match collation="i;ascii-casemap">b</A:text-match>' +
      '</A:prop-filter></A:filter>',
  ));
  assertEquals(readContactFilter(root), {
    test: 'allof',
    props: [{
      name: 'FN',
      test: 'allof',
      absent: false,
      matches: [
        {
          text: 'a',
          negate: false,
          collation: 'i;unicode-casemap',
          type: 'starts-with',
        },
        {
          text: 'b',
          negate: false,
          collation: 'i;ascii-casemap',
          type: 'contains',
        },
      ],
      params: [],
    }],
  });
  assertEquals(elements(root).length, 1);
  assertEquals(readContactFilter(el('', 'x')), { test: 'anyof', props: [] });
});

Deno.test('time ranges where there is no time', () => {
  const range = '<C:time-range start="20260101T000000Z"/>';
  const inside = (text: string) =>
    `<C:comp-filter name="VCALENDAR">${text}</C:comp-filter>`;
  const component = (name: string) =>
    inside(`<C:comp-filter name="${name}">${range}</C:comp-filter>`);
  const property = (name: string) =>
    inside(
      '<C:comp-filter name="VEVENT">' +
        `<C:prop-filter name="${name}">${range}</C:prop-filter></C:comp-filter>`,
    );
  assertEquals(refusal(inside(range)), [403, 'valid-filter']);
  assertEquals(refusal(component('VTIMEZONE')), [403, 'valid-filter']);
  assertEquals(refusal(component('X-OWN')), [403, 'supported-filter']);
  assertEquals(refusal(property('PRIORITY')), [403, 'valid-filter']);
  assertEquals(refusal(property('X-OWN')), [403, 'supported-filter']);
  for (const name of ['VEVENT', 'VTODO', 'VJOURNAL', 'VFREEBUSY']) {
    assertEquals(calendarFilter(component(name)).comps[0].name, name);
  }
  for (const name of ['DTSTART', 'DUE', 'COMPLETED', 'LAST-MODIFIED']) {
    assertEquals(calendarFilter(property(name)).comps[0].props[0].name, name);
  }
});
