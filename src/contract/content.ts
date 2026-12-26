// Reading iCalendar and vCard text. Pure functions: the text itself is always stored as the app sent it.
import type { CollectionType } from './revision.ts';

/** Milliseconds since 1970, start included, end excluded. `null` is open. */
export type TimeRange = { start: number | null; end: number | null };

export type TextMatch = {
  text: string;
  negate: boolean;
  collation: 'i;ascii-casemap' | 'i;octet' | 'i;unicode-casemap';
  type: 'equals' | 'contains' | 'starts-with' | 'ends-with';
};

export type ParamFilter = {
  name: string;
  absent: boolean;
  match: TextMatch | null;
};

/** RFC 4791, section 9.7. */
export type CompFilter = {
  name: string;
  absent: boolean;
  range: TimeRange | null;
  props: CalendarPropFilter[];
  comps: CompFilter[];
};
export type CalendarPropFilter = {
  name: string;
  absent: boolean;
  range: TimeRange | null;
  match: TextMatch | null;
  params: ParamFilter[];
};

/** RFC 6352, section 10.5. */
export type ContactFilter = {
  test: 'anyof' | 'allof';
  props: ContactPropFilter[];
};
export type ContactPropFilter = {
  name: string;
  test: 'anyof' | 'allof';
  absent: boolean;
  matches: TextMatch[];
  params: ParamFilter[];
};

export type Inspection =
  | {
    kind: 'ok';
    type: CollectionType;
    uid: string | null;
    /** `VEVENT`, `VTODO`, `VJOURNAL` or `VCARD`. */
    component: string;
  }
  | { kind: 'invalid'; reason: string };

export interface Content {
  /**
   * Section 5.3 of the Home-Facade API: one UID per item. Refuses only text whose UID or kind cannot be
   * told, or that could harm: an app may throw away an edit that is refused.
   */
  inspect(contentType: string, body: string): Inspection;
  /** `timezone` is the VTIMEZONE text for floating times, or `null` for UTC. */
  matchesCalendar(
    body: string,
    filter: CompFilter,
    timezone: string | null,
  ): boolean;
  matchesContact(body: string, filter: ContactFilter): boolean;
  /** RFC 4791, section 9.6.5: single events in UTC instead of a repeat rule. */
  /** `null` when the answer would be too large. */
  expand(body: string, range: { start: number; end: number }): string | null;
}
