// What an app may store: one calendar item or one contact, with one UID. Home-Facade API, section 5.3.
//
// An app may throw away an edit that is refused, so only text whose kind or UID cannot be told is refused,
// and text that could harm. Nothing here looks at dates or rules.
import type { Inspection } from '#altay/contract/content.ts';
import { ContentError } from './limits.ts';
import { type Component, parseTree } from './lines.ts';
import { uidsOf } from './tree.ts';

const TYPES = new Map([
  ['text/calendar', 'vcalendar'],
  ['text/vcard', 'vcard'],
  // Older names of the same format.
  ['text/x-vcard', 'vcard'],
  ['text/directory', 'vcard'],
]);

const ITEMS = ['vevent', 'vtodo', 'vjournal'];

/** The one UID of the components, or `null`. */
function commonUid(components: Component[]): string | null {
  const uids = new Set(components.flatMap(uidsOf));
  if (uids.size > 1) throw new ContentError('more than one UID');
  return uids.values().next().value ?? null;
}

function inspectCalendar(calendar: Component): Inspection {
  // Components that only one app knows do not make it another kind of item.
  const items = calendar.components.filter(({ name }) =>
    name !== 'vtimezone' && !name.startsWith('x-')
  );
  if (items.length === 0) throw new ContentError('no component');
  const [{ name }] = items;
  if (!ITEMS.includes(name)) throw new ContentError('unsupported component');
  if (items.some((item) => item.name !== name)) {
    throw new ContentError('components of different types');
  }
  const uid = commonUid(items);
  if (uid === null) throw new ContentError('no UID');
  return { kind: 'ok', type: 'calendar', uid, component: name.toUpperCase() };
}

function inspectCard(card: Component): Inspection {
  const uid = commonUid([card]);
  return { kind: 'ok', type: 'contacts', uid, component: 'VCARD' };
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
    if (expected && root.name !== expected) {
      throw new ContentError('not what the content type says');
    }
    if (root.name === 'vcalendar') return inspectCalendar(root);
    if (root.name === 'vcard') return inspectCard(root);
    throw new ContentError('neither a calendar nor a contact');
  } catch (error) {
    if (!(error instanceof ContentError)) throw error;
    return { kind: 'invalid', reason: error.message };
  }
}
