// Do two texts say the same to a person? Apps write their own copy of the same event with other line breaks, another
// order and new time stamps.
//
// When in doubt they differ: a refused edit is thrown away if a version says the same.
import { ContentError } from './limits.ts';
import { type Component, parseTree, type Property } from './lines.ts';

/** What apps write for themselves at every save. */
const BOOKKEEPING =
  /^(dtstamp|created|last-modified|sequence|prodid|rev|version|calscale|method|acknowledged|x-(moz|lic|wr|evolution|kde)-.*)$/;

export function isSameContent(one: string, other: string): boolean {
  if (one === other) return true;
  const [a, b] = [readable(one), readable(other)];
  return a !== null && a === b;
}

/** `null` for text that cannot be read. */
function readable(body: string): string | null {
  try {
    return JSON.stringify(essence(parseTree(body)));
  } catch (error) {
    if (error instanceof ContentError) return null;
    throw error;
  }
}

/** Everything that counts, in an order that does not depend on the app. Each part stays with its own. */
function essence({ name, properties, components }: Component): unknown[] {
  const counting = properties.filter((one) =>
    !BOOKKEEPING.test(one.name) &&
    // A reminder has a number only for the app.
    !(name === 'valarm' && one.name === 'uid')
  );
  return [
    name,
    sorted(counting.map((one) => propertyEssence(one, counting))),
    // Apps describe the same time zone in different ways.
    sorted(
      components.filter((one) => one.name !== 'vtimezone').map(essence),
    ),
  ];
}

/** A group such as `item1` only says what belongs together, so its number does not count. */
function propertyEssence(property: Property, all: Property[]): unknown[] {
  const { name, params, value, group } = property;
  const others = group === null
    ? []
    : all.filter((one) => one !== property && one.group === group);
  return [name, ...valueEssence(params, value), sorted(others.map(plain))];
}

const plain = ({ name, params, value }: Property): unknown[] => [
  name,
  ...valueEssence(params, value),
];

function valueEssence(params: Property['params'], value: string): unknown[] {
  const list = [...params].map(([name, values]) => [name, sorted(values)]);
  return [sorted(list), value.trim().replaceAll('\\N', '\\n')];
}

function sorted(list: unknown[]): string[] {
  return list.map((one) => JSON.stringify(one)).sort();
}
