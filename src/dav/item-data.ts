// `calendar-data` and `address-data` in reports.
import type { CollectionType } from '#altay/contract/revision.ts';
import { parseTimeRange } from './filters.ts';
import type { Dav } from './handler.ts';
import { DavError } from './http.ts';
import { type DataReader, isData, type PropRequest } from './multistatus.ts';
import { CALDAV } from './names.ts';
import { dataCondition } from './results.ts';
import { child, el, type Element } from './xml.ts';

const MEDIA: Record<CollectionType, { type: string; versions: string[] }> = {
  calendar: { type: 'text/calendar', versions: ['2.0'] },
  contacts: { type: 'text/vcard', versions: ['3.0', '4.0'] },
};

function isSupported(type: CollectionType, request: Element): boolean {
  const media = MEDIA[type];
  const { 'content-type': contentType, version } = request.attrs;
  return (contentType === undefined ||
    contentType.split(';')[0].trim().toLowerCase() === media.type) &&
    (version === undefined || media.versions.includes(version.trim()));
}

type Range = { start: number; end: number };

/** RFC 4791, section 9.6.5: both ends are required. */
function readExpand(request: Element): Range | null {
  const expand = child(request, CALDAV, 'expand');
  if (expand === null) return null;
  const range = parseTimeRange(expand);
  if (range === null || range.start === null || range.end === null) {
    throw new DavError(400);
  }
  return { start: range.start, end: range.end };
}

/**
 * Checks what the app asks for and returns the function that gives it. Items are always sent
 * whole, also when the app names single properties.
 */
export function dataReader(
  { content, reads, session }: Dav,
  type: CollectionType,
  request: PropRequest,
): DataReader {
  const asked = request.kind === 'named' ? request.names.find(isData) : null;
  if (asked && !isSupported(type, asked)) {
    throw new DavError(403, dataCondition(type, 'supported'));
  }
  const range = asked && type === 'calendar' ? readExpand(asked) : null;
  return (entry, resource) => {
    if (resource.kind !== 'item' || resource.item.body === undefined) {
      return null;
    }
    const isOwn = (entry.ns === CALDAV) === (type === 'calendar');
    if (!isOwn) return null;
    const { body, name, etag } = resource.item;
    if (range === null) {
      reads.note(
        session.device,
        { path: resource.collection.path, name },
        etag,
      );
    }
    const text = range === null ? body : content.expand(body, range);
    if (text === null) throw new DavError(403, el(CALDAV, 'max-instances'));
    return el(entry.ns, entry.name, text);
  };
}
