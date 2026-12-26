// Do two texts say the same to a person? Apps write their own copy of the same event with other line breaks, another
// order and new time stamps.
//
// When in doubt they differ: a refused edit is thrown away if a version says the same. So everything counts, except
// what is named here, and each exception must be something that no person can have changed:
//
// - line breaks, and the case of the names of components, properties and parameters
// - `BOOKKEEPING` below
// - the order of properties with different names, of parameters, of the values of TYPE, and of components
// - the number in a group such as `item1`, but not what belongs together
// - how a time zone is described, as long as it gives this item the same times
// - what is outside of the one object in the text
import { type Component, parseTree, type Property } from './lines.ts';
import { ContentError } from './limits.ts';
import { giveSameTimes } from './same-zones.ts';

/** What apps write for themselves at every save, by component. Anything that is not in here counts. */
const BOOKKEEPING: Record<string, string[]> = {
  vcalendar: ['prodid'],
  vevent: [
    'dtstamp',
    'created',
    'last-modified',
    'sequence',
    'x-moz-generation',
    // When reminders were last dismissed.
    'x-moz-lastack',
  ],
  // The numbers are only for the app.
  valarm: ['uid', 'x-wr-alarmuid', 'acknowledged'],
  vcard: ['prodid', 'rev'],
};
BOOKKEEPING.vtodo = BOOKKEEPING.vevent;
BOOKKEEPING.vjournal = BOOKKEEPING.vevent;

export function isSameContent(one: string, other: string): boolean {
  if (one === other) return true;
  const [a, b] = [readable(one), readable(other)];
  return a !== null && b !== null && essence(a) === essence(b) &&
    giveSameTimes(a, b);
}

/** `null` for text that cannot be read. */
function readable(body: string): Component | null {
  try {
    return parseTree(body);
  } catch (error) {
    if (error instanceof ContentError) return null;
    throw error;
  }
}

/** Everything that counts, in an order that does not depend on the app. Time zones are compared apart. */
function essence(component: Component): string {
  const { name, components } = component;
  return JSON.stringify([
    name,
    propertyEssences(component),
    components.filter((one) => one.name !== 'vtimezone').map(essence).sort(),
  ]);
}

function propertyEssences({ name: owner, properties }: Component): unknown[] {
  // The sort keeps the order of those with the same name: it can be one that a person chose.
  const counting = properties.filter((one) => !isBookkeeping(owner, one))
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const groups = groupNames(counting);
  return counting.map(({ name, group, params, value, text }) =>
    // A line that is no property is text that somebody wrote. Its case counts too.
    /^[a-z0-9-]+$/.test(name) && text.includes(':')
      ? [name, groups.get(group) ?? null, paramEssences(params), value]
      : [text]
  );
}

/** Did only the app write this? `owner` is the name of its component. The one place that decides it. */
export function isBookkeeping(
  owner: string,
  { name, value }: Property,
): boolean {
  if (owner === 'vcalendar' && name === 'calscale') {
    return value === 'GREGORIAN'; // as without it
  }
  return BOOKKEEPING[owner]?.includes(name) ?? false;
}

/** Numbered groups get the number of their first property here. Other names of groups stay. */
function groupNames(properties: Property[]): Map<string | null, string> {
  const names = new Map<string | null, string>();
  for (const { group } of properties) {
    if (group === null || names.has(group)) continue;
    const isNumbered = /^item\d+$/.test(group);
    names.set(group, isNumbered ? `item ${names.size}` : group);
  }
  return names;
}

/** What counts of the parameters, in an order that does not depend on the app. */
export function paramEssences(params: Property['params']): unknown[] {
  return [...params]
    // Only the values of TYPE are a set.
    .map((
      [name, values],
    ) => [name, name === 'type' ? values.toSorted() : values])
    .sort(([a], [b]) => a < b ? -1 : 1);
}
