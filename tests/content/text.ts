// Small texts for the tests. All people and events are invented.
import { DAY, dayNumber, HOUR, MINUTE, SECOND } from '#altay/content/dates.ts';

/** `20260105T090000`, as a wall time or as UTC. */
export function at(text: string): number {
  const part = (from: number, to: number) => Number(text.slice(from, to));
  return dayNumber(part(0, 4), part(4, 6), part(6, 8)) * DAY +
    part(9, 11) * HOUR + part(11, 13) * MINUTE + part(13, 15) * SECOND;
}

export const BERLIN = [
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Berlin',
  'BEGIN:DAYLIGHT',
  'DTSTART:19810329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'DTSTART:19961027T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'END:STANDARD',
  'END:VTIMEZONE',
];

export function lines(...list: string[]): string {
  return list.join('\r\n') + '\r\n';
}

export function calendar(...list: string[]): string {
  return lines(
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Altay//Test//EN',
    ...list,
    'END:VCALENDAR',
  );
}

/** One component with a UID. */
export function component(name: string, ...list: string[]): string[] {
  return [`BEGIN:${name}`, 'UID:one@altay.test', ...list, `END:${name}`];
}

export function event(...list: string[]): string {
  return calendar(...component('VEVENT', ...list));
}

export function card(...list: string[]): string {
  return lines('BEGIN:VCARD', 'VERSION:3.0', ...list, 'END:VCARD');
}
