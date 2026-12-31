// The first page: are both servers together, what needs the admin, and who was here last.
import type { Database } from '#altay/store/database.ts';
import { withoutProperties } from '#altay/store/admin/collections.ts';
import { listDevices, pendingRemovals } from '#altay/store/admin/devices.ts';
import {
  conflictGroups,
  refusedGroups,
} from '#altay/store/admin/item-group.ts';
import {
  isBetweenServers,
  ItemReader,
  listUnreadable,
} from '#altay/store/admin/items.ts';
import { countPeople } from '#altay/store/admin/people.ts';
import { recoveryState } from '#altay/store/admin/restores.ts';
import { countExposed } from '#altay/store/link/keep.ts';
import { minutesOf } from './link-minutes.ts';
import type { Found, LinkStatus, PublicServer } from './ports.ts';
import type { Address } from './profile.ts';
import type {
  Attention,
  Certificate,
  Link,
  Overview,
  Server,
  Timestamp,
} from './types.ts';

/** More than this is worth a word (Home-Facade API, 7.2). */
const CLOCK_LIMIT_MS = 60_000;
const MAX_ATTENTION = 10;
const MAX_DEVICES = 5;

export function linkOf(status: LinkStatus | null, now: Timestamp): Link {
  if (status === null) return { state: 'none' };
  const { changes, ...rest } = status;
  return { ...rest, minutes: minutesOf(changes, now) };
}

/** Can apps connect to Home now? */
export function isReady(
  address: Address | null,
  certificate: Certificate,
  now: Timestamp,
): address is Address {
  const { state } = certificate;
  return address !== null && (state === 'ready' || state === 'failed') &&
    certificate.validUntil !== null && certificate.validUntil > now;
}

export function viewServer(
  server: PublicServer,
  address: Address | null,
  now: Timestamp,
): Server {
  return {
    now,
    publicName: address?.name ?? null,
    link: linkOf(server.link(), now),
    certificate: server.certificate(),
  };
}

export async function viewOverview(
  db: Database,
  { now, publicName, link, certificate }: Server,
  found: Found,
  isFull: boolean,
): Promise<Overview> {
  const { first, total } = await attentionOf(
    db,
    link,
    certificate,
    found,
    isFull,
  );
  const seen = listDevices(db).filter(({ lastSeen }) => lastSeen !== null);
  const unseen = listDevices(db).filter(({ lastSeen }) => lastSeen === null);
  return {
    now,
    publicName,
    link,
    attention: first,
    attentionTotal: total,
    devices: [...seen, ...unseen].slice(0, MAX_DEVICES),
    people: countPeople(db),
  };
}

/** Opens only the conflicts that are shown. */
async function attentionOf(
  db: Database,
  link: Link,
  certificate: Certificate,
  found: Found,
  isFull: boolean,
): Promise<{ first: Attention[]; total: number }> {
  const all: (() => Attention | Promise<Attention>)[] = [];
  if (isFull) all.push(() => ({ kind: 'home-full' }));
  for (const collection of await withoutProperties(db)) {
    all.push(() => ({ kind: 'nameless', collection }));
  }
  const exposed = countExposed(db);
  if (exposed > 0) all.push(() => ({ kind: 'keys', collections: exposed }));
  if (found.asked) all.push(() => ({ kind: 'unexpected-restore' }));
  const recovery = recoveryState(db, found);
  if (recovery !== 'none') {
    all.push(() => ({ kind: 'recovery', state: recovery }));
  }
  const problem = link.state === 'none' ? null : link.problem;
  if (problem !== null) all.push(() => ({ kind: 'link', problem }));
  if (certificate.state === 'failed') {
    all.push(() => ({ kind: 'certificate', certificate }));
  }
  for (const removal of pendingRemovals(db)) {
    all.push(() => ({ kind: 'removal', removal }));
  }
  const difference = clockProblem(link);
  const reader = new ItemReader(db);
  let isSaid = difference === null;
  for (const group of conflictGroups(db)) {
    const clockDifference = isBetweenServers(group) ? difference : null;
    if (clockDifference !== null && all.length < MAX_ATTENTION) isSaid = true;
    all.push(async () => ({
      kind: 'conflict',
      item: await reader.conflict(group),
      clockDifference,
    }));
  }
  for (const one of refusedGroups(db)) {
    all.push(async () => ({
      kind: 'refused',
      edit: await reader.refused(one),
    }));
  }
  for (const edit of await listUnreadable(db)) {
    all.push(() => ({ kind: 'unreadable', edit }));
  }
  if (!isSaid) {
    all.push(() => ({ kind: 'clocks', clockDifference: difference! }));
  }
  const first: Attention[] = [];
  for (const describe of all.slice(0, MAX_ATTENTION)) {
    first.push(await describe());
  }
  return { first, total: all.length };
}

function clockProblem(link: Link): number | null {
  const difference = link.state === 'none' ? null : link.clockDifference;
  return difference !== null && Math.abs(difference) > CLOCK_LIMIT_MS
    ? difference
    : null;
}
