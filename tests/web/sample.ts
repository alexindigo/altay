import type { ItemContent, ItemView, Version } from '../../src/admin/types.ts';
import { createFormats } from '../../web/src/client/format.ts';

export const formats = createFormats(true, 'America/New_York');
/** 10:42 AM, Saturday, December 26, 2026 in New York. */
export const NOW = Date.UTC(2026, 11, 26, 15, 42);

export function version(
  id: string,
  state: Version['state'],
  start: string,
  more: Partial<Pick<Version, 'recordedBy' | 'recordedAt'>> = {},
): Version & { content: ItemContent } {
  return {
    id,
    state,
    recordedBy: 'home',
    recordedAt: NOW,
    deletedAt: NOW,
    waitsFor: null,
    person: null,
    device: null,
    content: {
      title: 'Rehearsal',
      start: { date: '2026-12-27', time: start, zone: 'America/New_York' },
      end: { date: '2026-12-27', time: '20:00', zone: 'America/New_York' },
      place: 'Hall',
      details: [],
    },
    ...more,
  } as Version & { content: ItemContent };
}

export function item(versions: Version[]): ItemView {
  return {
    id: 'item',
    kind: 'event',
    title: 'Rehearsal',
    date: '2026-12-27',
    collection: {
      id: 'c',
      name: 'Family',
      color: null,
      contents: ['events'],
      removed: false,
    },
    changedAt: NOW,
    versions,
    otherDifferences: false,
    clockDifference: null,
  };
}
