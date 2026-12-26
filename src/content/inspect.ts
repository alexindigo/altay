// What an app may store: one calendar item or one contact, with one UID.
// Home-Facade API, section 5.3, and RFC 4791, section 4.1.
import type { Inspection } from '#altay/contract/content.ts';
import { Budget, ContentError } from './limits.ts';
import { readTiming, Zones } from './timing.ts';
import {
  type Component,
  parseTree,
  propertiesOf,
  propertyOf,
  uidsOf,
} from './tree.ts';
import { UTC } from './zone.ts';

const TYPES = new Map([
  ['text/calendar', 'vcalendar'],
  ['text/vcard', 'vcard'],
  // Older names of the same format.
  ['text/x-vcard', 'vcard'],
  ['text/directory', 'vcard'],
]);

const ITEMS = ['vevent', 'vtodo', 'vjournal'];

function inspectCalendar(calendar: Component): Inspection {
  if (propertyOf(calendar, 'method')) {
    throw new ContentError('a METHOD is only for messages');
  }
  const items = calendar[2].filter(([name]) => name !== 'vtimezone');
  if (items.length === 0) throw new ContentError('no component');
  const [name] = items[0];
  if (!ITEMS.includes(name)) throw new ContentError('unsupported component');
  if (items.some((item) => item[0] !== name)) {
    throw new ContentError('components of different types');
  }
  const uids = new Set<string>();
  // Only reads the values. Nothing here takes steps.
  const zones = new Zones(calendar, UTC, new Budget(0));
  for (const item of items) {
    const own = uidsOf(item);
    if (own.length === 0) throw new ContentError('a component has no UID');
    own.forEach((uid) => uids.add(uid));
    const timing = readTiming(item, zones);
    if (name === 'vevent' && !timing.start) {
      throw new ContentError('an event has no start');
    }
  }
  if (uids.size > 1) throw new ContentError('more than one UID');
  const [uid] = uids;
  return { kind: 'ok', type: 'calendar', uid, component: name.toUpperCase() };
}

function inspectCard(card: Component): Inspection {
  const versions = propertiesOf(card, 'version').map((version) => version[3]);
  if (versions.length !== 1 || !['3.0', '4.0'].includes(String(versions[0]))) {
    throw new ContentError('not vCard 3.0 or 4.0');
  }
  const uids = uidsOf(card);
  if (uids.length > 1) throw new ContentError('more than one UID');
  return {
    kind: 'ok',
    type: 'contacts',
    uid: uids[0] ?? null,
    component: 'VCARD',
  };
}

/** Without a content type, the text itself says what it is. */
export function inspectText(contentType: string, body: string): Inspection {
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  const expected = TYPES.get(mediaType);
  if (mediaType !== '' && !expected) {
    return { kind: 'invalid', reason: 'unsupported content type' };
  }
  try {
    const root = parseTree(body);
    if (expected && root[0] !== expected) {
      throw new ContentError('not what the content type says');
    }
    if (root[0] === 'vcalendar') return inspectCalendar(root);
    if (root[0] === 'vcard') return inspectCard(root);
    throw new ContentError('neither a calendar nor a contact');
  } catch (error) {
    if (!(error instanceof ContentError)) throw error;
    return { kind: 'invalid', reason: error.message };
  }
}
