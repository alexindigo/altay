// RFC 6352, section 10.5: which contacts a search finds.
import type {
  ContactFilter,
  ContactPropFilter,
} from '#altay/contract/content.ts';
import type { Component, Property } from './lines.ts';
import { matchesParam, matchesText } from './match.ts';
import { textOf } from './tree.ts';

/** Without a group, the name stands for the property in any group. */
function hasName(property: Property, name: string): boolean {
  const [last, group] = name.toLowerCase().split('.').reverse();
  if (property.name !== last) return false;
  return group === undefined || property.group === group;
}

function test(kind: 'anyof' | 'allof', results: (() => boolean)[]): boolean {
  return kind === 'anyof'
    ? results.some((result) => result())
    : results.every((result) => result());
}

function matchesProperty(filter: ContactPropFilter, card: Component): boolean {
  const found = card.properties.filter((property) =>
    hasName(property, filter.name)
  );
  if (filter.absent) return found.length === 0;
  if (filter.matches.length + filter.params.length === 0) {
    return found.length > 0;
  }
  // All conditions are about the same property, such as one phone number with its type.
  return found.some((property) =>
    test(filter.test, [
      ...filter.matches.map((match) => () =>
        matchesText(match, [textOf(property)])
      ),
      ...filter.params.map((param) => () => matchesParam(param, property)),
    ])
  );
}

/** A filter without conditions finds everything. */
export function cardMatches(filter: ContactFilter, card: Component): boolean {
  return filter.props.length === 0 || test(
    filter.test,
    filter.props.map((prop) => () => matchesProperty(prop, card)),
  );
}
