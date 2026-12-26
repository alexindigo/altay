// Data for the tests of the DAV layer. All of it is invented.
import { FakeVault, type FakeVaultOptions } from '#altay/testing/fake-vault.ts';

export const PASSWORD = 'open sesame';

export function basic(user: string, password: string): string {
  const bytes = new TextEncoder().encode(`${user}:${password}`);
  return `Basic ${btoa(String.fromCharCode(...bytes))}`;
}

/** Anna has a calendar and an address book, and reads a calendar of Ben. */
export function family(options: FakeVaultOptions = {}): FakeVault {
  const vault = new FakeVault(options);
  vault.addUser('anna', PASSWORD);
  vault.addUser('ben', PASSWORD);
  vault.addCollection('anna', 'calendar', 'work', {
    displayName: 'Work',
    color: '#FF2968FF',
    order: 2,
  });
  vault.addCollection('anna', 'calendar', 'tasks', { components: ['VTODO'] });
  vault.addCollection('anna', 'contacts', 'people', { displayName: 'People' });
  vault.addCollection('ben', 'calendar', 'club');
  vault.share('ben', 'club', 'anna', 'read');
  return vault;
}

export function event(
  uid: string,
  start = '20260105T100000Z',
  more = '',
): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Altay//Test//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20260101T000000Z',
    `DTSTART:${start}`,
    `SUMMARY:Event ${uid}${more}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

export function task(uid: string): string {
  return event(uid).replaceAll('VEVENT', 'VTODO');
}

export function card(uid: string, name: string): string {
  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `UID:${uid}`,
    `FN:${name}`,
    'END:VCARD',
    '',
  ].join('\r\n');
}

const NAMESPACES = 'xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" ' +
  'xmlns:A="urn:ietf:params:xml:ns:carddav" ' +
  'xmlns:S="http://calendarserver.org/ns/" ' +
  'xmlns:I="http://apple.com/ns/ical/"';

/** `root` such as `D:propfind`. */
export function xml(root: string, inner: string, attributes = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<${root} ${NAMESPACES}${attributes}>${inner}</${root}>`;
}
