// A small `Content` for tests of the DAV layer, until the real one is used. It knows only
// single events with UTC times and single vCards.
import type {
  CompFilter,
  ContactFilter,
  Content,
  Inspection,
  TextMatch,
  TimeRange,
} from '#altay/contract/content.ts';
import { parseUtc } from '#altay/dav/filters.ts';

function lineOf(body: string, name: string): string | null {
  return new RegExp(`^${name}(?:;[^:\\r\\n]*)?:(.*)$`, 'im')
    .exec(body)?.[1].trim() ?? null;
}

function matchesText(value: string, match: TextMatch): boolean {
  const fold = (text: string) =>
    match.collation === 'i;octet' ? text : text.toLowerCase();
  const [a, b] = [fold(value), fold(match.text)];
  const found = match.type === 'equals'
    ? a === b
    : match.type === 'starts-with'
    ? a.startsWith(b)
    : match.type === 'ends-with'
    ? a.endsWith(b)
    : a.includes(b);
  return found !== match.negate;
}

function timeOf(body: string, name: string): number | null {
  const value = lineOf(body, name);
  return value === null ? null : parseUtc(`${value.replace(/Z$/, '')}Z`) ?? 0;
}

/** RFC 4791, section 9.9, for DTSTART and DTEND. A task without a date is always found. */
function overlaps(body: string, range: TimeRange | null): boolean {
  const start = timeOf(body, 'DTSTART');
  if (range === null || start === null) return true;
  const end = timeOf(body, 'DTEND');
  const isLate = range.start === null ||
    (end === null ? start >= range.start : end > range.start);
  return isLate && (range.end === null || start < range.end);
}

export class SmallContent implements Content {
  /** The time zone of the last query. */
  timezone: string | null = null;

  inspect(_contentType: string, body: string): Inspection {
    const uid = lineOf(body, 'UID');
    if (/^BEGIN:VCARD\r?\n[^]*\nEND:VCARD\s*$/.test(body)) {
      return { kind: 'ok', type: 'contacts', uid, component: 'VCARD' };
    }
    const component = /^BEGIN:(VEVENT|VTODO|VJOURNAL)\r?$/m.exec(body)?.[1];
    if (
      component === undefined || uid === null ||
      !/^BEGIN:VCALENDAR\r?\n[^]*\nEND:VCALENDAR\s*$/.test(body)
    ) return { kind: 'invalid', reason: 'not a calendar' };
    return { kind: 'ok', type: 'calendar', uid, component };
  }

  matchesCalendar(
    body: string,
    filter: CompFilter,
    timezone: string | null,
  ): boolean {
    this.timezone = timezone;
    return filter.comps.every((comp) => {
      const exists = body.includes(`BEGIN:${comp.name}`);
      if (comp.absent) return !exists;
      if (!exists) return false;
      if (!overlaps(body, comp.range)) return false;
      return comp.props.every((prop) => {
        const value = lineOf(body, prop.name);
        if (prop.absent || value === null) return prop.absent && value === null;
        return prop.match === null || matchesText(value, prop.match);
      });
    });
  }

  matchesContact(body: string, filter: ContactFilter): boolean {
    if (filter.props.length === 0) return true;
    const checks = filter.props.map((prop) => {
      const value = lineOf(body, prop.name);
      if (prop.absent || value === null) return prop.absent && value === null;
      const found = prop.matches.map((match) => matchesText(value, match));
      if (found.length === 0) return true;
      return prop.test === 'anyof'
        ? found.includes(true)
        : !found.includes(false);
    });
    return filter.test === 'anyof'
      ? checks.includes(true)
      : !checks.includes(false);
  }

  expand(body: string, range: { start: number; end: number }): string | null {
    if (body.includes('TOO-MANY')) return null;
    return body.replace(
      'END:VEVENT',
      `X-EXPANDED:${range.start}-${range.end}\r\nEND:VEVENT`,
    );
  }
}
