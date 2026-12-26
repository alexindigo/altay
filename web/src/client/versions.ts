// Comparing the versions of one event, task or contact.
import type {
  Contents,
  Deletion,
  DetailName,
  ItemContent,
  ItemView,
  LocalTime,
  Version,
} from '../../../src/admin/types.ts';
import { duration, type Formats } from './format.ts';

export type Fact = { label: string; value: string };

const detailLabel: Record<DetailName, string> = {
  notes: 'Notes',
  repeats: 'Repeats',
  'changed-dates': 'Changed dates',
  reminder: 'Reminder',
  guests: 'Guests',
  status: 'Status',
  link: 'Link',
  email: 'Email',
  phone: 'Phone',
  address: 'Address',
  birthday: 'Birthday',
  organization: 'Organization',
};

export const untitled: Record<Contents, string> = {
  events: 'Event without a title',
  tasks: 'Task without a title',
  contacts: 'Contact without a name',
};

export function itemTitle(
  item: { title: string | null; collection: { contents: Contents } },
): string {
  return item.title?.trim() || untitled[item.collection.contents];
}

export function shownVersion(item: ItemView): Version | null {
  return item.versions.find(({ state }) => state === 'shown') ?? null;
}

/** The shown one first, then every other edit that nobody has decided about. */
export function competing(item: ItemView): Version[] {
  const others = item.versions.filter(({ state }) => state === 'competing');
  const shown = shownVersion(item);
  return others.length && shown ? [shown, ...others] : [];
}

/** The edits that were not applied. */
export function refusedEdits(item: ItemView): Version[] {
  return item.versions.filter(({ state }) => state === 'refused');
}

const waiting = {
  'server': 'once the public server has it',
  'other-version': 'once the other version is gone',
};

/** For a list: when it is deleted for good, or what has to happen first. */
export function deletionWords(
  { deletedAt, waitsFor }: Deletion,
  formats: Formats,
): string {
  return waitsFor === null
    ? `Auto-delete: ${formats.fullDate(deletedAt)}`
    : `Deleted ${waiting[waitsFor]}`;
}

/** The same within a sentence: `4:00 PM on June 24, 2027`. */
export function deletionOf(
  what: string,
  { deletedAt, waitsFor }: Deletion,
  formats: Formats,
): string {
  return waitsFor === null
    ? `${what} on ${formats.fullDate(deletedAt)}`
    : `${what} ${waiting[waitsFor]}`;
}

/** What a restore has to name, so that nothing newer is replaced unseen. */
export function seenIds(item: ItemView): string[] {
  return item.versions
    .filter(({ state }) => state === 'shown' || state === 'competing')
    .map(({ id }) => id);
}

const milliseconds = (at: LocalTime) =>
  Date.parse(`${at.date}T${at.time ?? '00:00'}:00Z`);

/** `null` when the two cannot be compared, such as two time zones. */
export function lengthOf(content: ItemContent): string | null {
  const { start, end } = content;
  if (!start || !end || start.zone !== end.zone) return null;
  if ((start.time === null) !== (end.time === null)) return null;
  const length = milliseconds(end) - milliseconds(start);
  if (length < 0) return null;
  if (start.time === null) return duration(length + 24 * 60 * 60_000);
  return length === 0 ? null : duration(length);
}

function dayAndTime(
  at: LocalTime,
  formats: Formats,
  withYear: boolean,
): string {
  const day = formats.eventDay(at.date, withYear);
  const time = formats.eventTime(at);
  return time === null ? day : `${day}, ${time}`;
}

const keyTime = (content: ItemContent) => content.start ?? content.end;

/** The short form of a date has no year, which is not enough when they differ. */
function yearsDiffer(versions: Version[]): boolean {
  const years = versions.flatMap(({ content }) =>
    [content?.start, content?.end].flatMap((at) => at?.date.slice(0, 4) ?? [])
  );
  return new Set(years).size > 1;
}

/** What the large words are about. */
export type Lead = 'time' | 'title' | 'place';

export type Headline = {
  lead: Lead;
  words: string;
  /** The same inside a sentence. `null` when it does not tell the version apart, or is too long for that. */
  name: string | null;
  /** The time, also when something else leads. `null` for a contact and a deletion. */
  when: string | null;
};

const LONGEST_NAME = 40;

/** The time of each version, with the day only where the days differ. */
function timesOf(versions: Version[], formats: Formats): (string | null)[] {
  const times = versions.map(({ content }) => content && keyTime(content));
  const known = times.filter((at) => at !== null);
  const oneDay = new Set(known.map(({ date }) => date)).size === 1 &&
    versions.every(({ content }, index) => !content || times[index]);
  const withYear = yearsDiffer(versions);
  return versions.map(({ content }, index) => {
    const at = times[index];
    if (!at) return content && known.length ? 'No date' : null;
    const time = formats.eventTime(at);
    if (time === null) return formats.eventDay(at.date, withYear);
    return oneDay ? time : dayAndTime(at, formats, withYear);
  });
}

/** Leads with what differs: the time, else the title, else the place. */
export function headlines(versions: Version[], formats: Formats): Headline[] {
  const times = timesOf(versions, formats);
  const title = ({ content }: Version) => content?.title?.trim() || null;
  const place = ({ content }: Version) => content?.place?.trim() || null;
  const found: Record<Lead, (string | null)[]> = {
    time: times,
    title: versions.map(title),
    place: versions.map(place),
  };
  const kinds = (lead: Lead) =>
    new Set(found[lead].filter((_, index) => versions[index].content)).size;
  const leads: Lead[] = times.some((time) => time !== null)
    ? ['time', 'title', 'place']
    : ['title', 'place'];
  const some = versions.filter(({ content }) => content).length;
  const lead = leads.find((one) => some > 1 && kinds(one) === some) ??
    leads.find((one) => kinds(one) > 1) ?? leads[0];
  const missing = { time: 'No date', title: 'No title', place: 'No place' };
  const all = found[lead];
  return versions.map(({ content }, index) => {
    const own = all[index];
    const isOnly = all.filter((one) => one === own).length === 1;
    const fits = own !== null && isOnly && own.length <= LONGEST_NAME;
    return {
      lead,
      words: content ? own ?? missing[lead] : 'Deleted',
      name: !fits ? null : lead === 'time' ? own : `"${own}"`,
      when: times[index],
    };
  });
}

/** `1 hour / Cedar Hall`, and what else the headline does not say. */
export function summary(
  content: ItemContent | null,
  { lead, when }: Pick<Headline, 'lead' | 'when'>,
): string {
  if (!content) return 'The event was deleted';
  return [
    lead !== 'time' && when,
    lengthOf(content),
    lead !== 'place' && content.place,
  ].filter(Boolean).join(' / ');
}

function factsOf(
  content: ItemContent,
  formats: Formats,
  { withEnd, withYear }: { withEnd: boolean; withYear: boolean },
): Fact[] {
  const zone = keyTime(content)?.zone;
  const facts: Fact[] = [{ label: 'Title', value: content.title ?? 'None' }];
  if (content.end && withEnd) {
    facts.push({
      label: content.start ? 'Ends' : 'Due',
      value: dayAndTime(content.end, formats, withYear) +
        (content.end.zone && content.end.zone !== zone
          ? ` (${content.end.zone})`
          : ''),
    });
  }
  if (zone) facts.push({ label: 'Time zone', value: zone });
  const byLabel = new Map<string, string[]>();
  for (const { name, value } of content.details) {
    const label = detailLabel[name] ?? 'Other';
    byLabel.set(label, [...byLabel.get(label) ?? [], value]);
  }
  for (const [label, values] of byLabel) {
    facts.push({ label, value: values.join(', ') });
  }
  return facts;
}

/** For each version, everything that is not the same in all of them. What it has not is `None`. */
export function differences(versions: Version[], formats: Formats): Fact[][] {
  // The end is known from the start and the length, which are always shown.
  const withEnd = versions.some(({ content }) =>
    content !== null && lengthOf(content) === null
  );
  const withYear = yearsDiffer(versions);
  const all = versions.map(({ content }) =>
    content ? factsOf(content, formats, { withEnd, withYear }) : null
  );
  const known = all.filter((facts) => facts !== null);
  const leads = new Set(headlines(versions, formats).map(({ lead }) => lead));
  const labels = [...new Set(known.flat().map(({ label }) => label))]
    .filter((label) => label !== 'Title' || !leads.has('title'));
  const valueIn = (facts: Fact[], label: string) =>
    facts.find((fact) => fact.label === label)?.value ?? 'None';
  const differing = labels.filter((label) =>
    new Set(known.map((facts) => valueIn(facts, label))).size > 1
  );
  return all.map((facts) =>
    facts
      ? differing.map((label) => ({ label, value: valueIn(facts, label) }))
      : []
  );
}

/** Why the shown version is shown. */
export function whyShown(versions: Version[], shown: string): string {
  const [first, ...others] = versions;
  if (!first || !others.length) return '';
  if (others.some(({ recordedAt }) => recordedAt === first.recordedAt)) {
    return 'The times of the edits match, so Altay picked one. Home and Away pick the same.';
  }
  const server = first.recordedBy === 'home' ? 'Home' : 'the public server';
  return `Altay shows ${shown} because ${server} recorded that edit last.`;
}
