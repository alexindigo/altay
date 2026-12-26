import { assert } from '@std/assert';
import { isSameContent } from '#altay/content/same.ts';

const text = (...lines: string[]) => lines.join('\r\n') + '\r\n';

const event = (...lines: string[]) =>
  text(
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    ...lines,
    'END:VEVENT',
    'END:VCALENDAR',
  );

Deno.test('another way of writing is the same content', () => {
  const one = text(
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//One//EN',
    'BEGIN:VTIMEZONE',
    'TZID:Europe/Berlin',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    'UID:u',
    'DTSTAMP:20261226T100000Z',
    'DTSTART;TZID=Europe/Berlin:20270101T100000',
    'SUMMARY:Breakfast with everybody',
    'ATTENDEE;CN=Zoe;PARTSTAT=ACCEPTED:mailto:zoe@example.test',
    'END:VEVENT',
    'END:VCALENDAR',
  );
  const other = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Two//EN',
    'BEGIN:VEVENT',
    'SUMMARY:Breakfast with',
    '  everybody',
    'attendee;partstat=ACCEPTED;cn=Zoe:mailto:zoe@example.test',
    'DTSTART;TZID=Europe/Berlin:20270101T100000',
    'SEQUENCE:4',
    'LAST-MODIFIED:20261226T120000Z',
    'X-MOZ-GENERATION:3',
    'UID:u',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\n');
  assert(isSameContent(one, other));
  assert(isSameContent(other, one));
});

Deno.test('anything that a person wrote or chose is a difference', () => {
  const base = ['UID:u', 'SUMMARY:One', 'DTSTART:20270101T100000Z'];
  const one = event(...base);
  const others = [
    event('UID:u', 'SUMMARY:one', 'DTSTART:20270101T100000Z'),
    event(...base, 'LOCATION:Here'),
    event(...base, 'X-APPLE-TRAVEL-DURATION:PT30M'),
    event(...base, 'SUMMARY:One'),
    event('UID:u', 'SUMMARY:One', 'DTSTART;TZID=Europe/Berlin:20270101T100000'),
    event(...base, 'BEGIN:VALARM', 'TRIGGER:-PT5M', 'END:VALARM'),
  ];
  for (const other of others) assert(!isSameContent(one, other));
});

Deno.test('what belongs to a reminder or a label stays with it', () => {
  const alarm = (action: string, trigger: string) => [
    'BEGIN:VALARM',
    `ACTION:${action}`,
    `TRIGGER:${trigger}`,
    'END:VALARM',
  ];
  const [sound, mail] = ['AUDIO', 'EMAIL'];
  const one = event(...alarm(sound, '-PT5M'), ...alarm(mail, '-PT9M'));
  const turned = event(...alarm(mail, '-PT9M'), ...alarm(sound, '-PT5M'));
  const swapped = event(...alarm(sound, '-PT9M'), ...alarm(mail, '-PT5M'));
  assert(isSameContent(one, turned));
  assert(!isSameContent(one, swapped));

  const card = (a: string, b: string, first: string, second: string) =>
    text(
      'BEGIN:VCARD',
      'FN:Zoe',
      `${a}.TEL:1`,
      `${a}.X-ABLabel:${first}`,
      `${b}.TEL:2`,
      `${b}.X-ABLabel:${second}`,
      'END:VCARD',
    );
  const contact = card('item1', 'item2', 'boat', 'hut');
  assert(isSameContent(contact, card('item4', 'item3', 'boat', 'hut')));
  assert(!isSameContent(contact, card('item1', 'item2', 'hut', 'boat')));
});

Deno.test('text that cannot be read is only the same as itself', () => {
  assert(isSameContent('nonsense', 'nonsense'));
  assert(!isSameContent('nonsense', 'nonsense '));
  assert(!isSameContent('nonsense', event('UID:u')));
});
