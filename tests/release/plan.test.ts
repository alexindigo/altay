import { assertEquals, assertThrows } from '@std/assert';
import { imageTags, notesFor, requireFit } from '../../deploy/release/plan.ts';

Deno.test('a tag has to be the version in deno.json, with a v', () => {
  requireFit('v1.2.3', '1.2.3');
  requireFit('v0.1.0', '0.1.0');
  for (const tag of ['v1.2.4', 'v1.2.30', 'v11.2.3']) {
    assertThrows(() => requireFit(tag, '1.2.3'), Error, 'deno.json has 1.2.3');
  }
  for (const tag of ['1.2.3', 'v1.2', 'v1.2.3-rc1', 'v01.2.3', 'v1.2.3.4']) {
    // Also when deno.json has the same.
    const same = tag.replace(/^v/, '');
    assertThrows(() => requireFit(tag, same), Error, 'not a version tag');
  }
});

Deno.test('the first version is also the latest', () => {
  assertEquals(imageTags('v0.1.0', ['v0.1.0', '']), ['0.1.0', '0.1', 'latest']);
  assertEquals(imageTags('v1.0.0', ['v0.9.0', 'v1.0.0']), [
    '1.0.0',
    '1.0',
    '1',
    'latest',
  ]);
});

Deno.test('a correction of an older version takes no name from a newer one', () => {
  const all = ['v1.2.9', 'v1.2.10', 'v1.10.0', 'v2.0.0', 'v2.0.0-rc1', 'try'];
  assertEquals(imageTags('v1.2.9', all), ['1.2.9']);
  assertEquals(imageTags('v1.2.10', all), ['1.2.10', '1.2']);
  assertEquals(imageTags('v1.10.0', all), ['1.10.0', '1.10', '1']);
  assertEquals(imageTags('v2.0.0', all), ['2.0.0', '2.0', '2', 'latest']);
});

Deno.test('a tag that was removed meanwhile gets no names', () => {
  for (const all of [[], [''], ['v0.1.1']]) {
    assertThrows(() => imageTags('v0.1.0', all), Error, 'no tag v0.1.0');
  }
});

Deno.test('the notes are the part of the changelog about this version', () => {
  const changelog = `# Changelog

## Unreleased

Soon.

## 0.1.10 - 2027-02-01

Ten.

### Fixed

- One.

## 0.1.1

One.

## 0.1.0 - 2027-01-01
`;
  assertEquals(notesFor(changelog, 'Unreleased'), 'Soon.');
  assertEquals(notesFor(changelog, '0.1.10'), 'Ten.\n\n### Fixed\n\n- One.');
  assertEquals(notesFor(changelog, '0.1.1'), 'One.');
  for (const missing of ['0.1.0', '0.1', '0.2.0']) {
    assertThrows(() => notesFor(changelog, missing), Error, missing);
  }
  // The file ends with the heading.
  assertThrows(() => notesFor('## 0.1.0', '0.1.0'), Error, '0.1.0');
});
