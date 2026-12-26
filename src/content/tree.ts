// Finding, reading and writing the properties of a component.
import ICAL from 'ical.js';
import { ContentError } from './limits.ts';
import type { Component, Property } from './lines.ts';

export function propertiesOf(component: Component, name: string): Property[] {
  return component.properties.filter((property) => property.name === name);
}

export function propertyOf(
  component: Component,
  name: string,
): Property | null {
  return component.properties.find((property) => property.name === name) ??
    null;
}

/** The first value of a parameter, or `null`. */
export function paramOf(property: Property, name: string): string | null {
  return property.params.get(name)?.[0] ?? null;
}

/** The value without escapes. */
export function textOf(property: Property): string {
  return property.value.replace(
    /\\([\\;,nN])/g,
    (_, character) => /n/i.test(character) ? '\n' : character,
  );
}

/** The UIDs of a component, without repeats. A blank UID is no UID. */
export function uidsOf(component: Component): string[] {
  const uids = propertiesOf(component, 'uid').map(textOf);
  return [...new Set(uids.filter((uid) => uid.trim() !== ''))];
}

/**
 * The values of a date, duration, period or rule, as ical.js gives them: text, or an object for a rule.
 * Throws `ContentError` if they do not have their form.
 */
export function valuesOf(property: Property): unknown[] {
  const name = property.name.toUpperCase();
  const type = paramOf(property, 'value');
  const param = type === null ? '' : `;VALUE=${writtenType(type)}`;
  // Rules are not case sensitive, but ical.js wants uppercase.
  const value = name === 'RRULE'
    ? property.value.trim().toUpperCase()
    : property.value.trim();
  try {
    return ICAL.parse.property(`${name}${param}:${value}`).slice(3);
  } catch {
    // The message of ical.js quotes the text, so it is not passed on.
    throw new ContentError('a value is not readable');
  }
}

function writtenType(type: string): string {
  if (!/^[\w-]+$/.test(type)) throw new ContentError('an unknown type');
  return type;
}

/** The lines of a component, folded. */
export function writeComponent(component: Component): string[] {
  const name = component.name.toUpperCase();
  return [
    `BEGIN:${name}`,
    ...component.properties.map(writeProperty),
    ...component.components.flatMap(writeComponent),
    `END:${name}`,
  ];
}

export function writeProperty(property: Property): string {
  return ICAL.helpers.foldline(property.text);
}
