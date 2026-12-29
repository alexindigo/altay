// What the state of the link means, in words. Home's own observations, never what devices do.
import type {
  Certificate,
  Link,
  LinkProblem,
  Minute,
  Timestamp,
} from '../../../src/admin/types.ts';
import type { Formats } from './format.ts';

const MINUTE = 60_000;

export type LinkView = {
  look: 'local' | 'linked' | 'down' | 'retry';
  title: string;
  status: string;
  /** Nothing below the shore when there is no public server. */
  record: {
    lastSync: string;
    from: string;
    to: string;
    minutes: Minute[];
    /** The same as the strip, for someone who cannot see it. */
    summary: string;
    someUnknown: boolean;
  } | null;
};

type Span = { kind: Minute; from: number; to: number };

export function spans(minutes: Minute[]): Span[] {
  const found: Span[] = [];
  minutes.forEach((kind, index) => {
    const last = found[found.length - 1];
    if (last?.kind === kind) last.to = index + 1;
    else found.push({ kind, from: index, to: index + 1 });
  });
  return found;
}

export function describeMinutes(
  minutes: Minute[],
  at: (index: number) => string,
): string {
  const notUp = spans(minutes).filter(({ kind }) => kind !== 'up');
  if (!notUp.length) return 'Connected throughout.';
  return notUp.map(({ kind, from, to }) => {
    const what = kind === 'down' ? 'Disconnected' : 'No reading';
    if (from === 0 && to === minutes.length) return `${what} throughout.`;
    if (to === minutes.length) return `${what} since ${at(from)}.`;
    return `${what} from ${at(from)} until ${at(to)}.`;
  }).join(' ');
}

export function describeLink(
  link: Link,
  now: Timestamp,
  formats: Formats,
  /** `first`: nobody has connected a device yet. `certificate`: phones cannot use the public server yet. */
  context: { first?: boolean; certificate?: Certificate['state'] } = {},
): LinkView {
  if (link.state === 'none') {
    return {
      look: 'local',
      title: context.first ? 'Ready to connect' : 'Syncing at home',
      status: 'Home only',
      record: null,
    };
  }
  const start = now - (link.minutes.length - 1) * MINUTE;
  const at = (index: number) => formats.time(start + index * MINUTE);
  const record = {
    lastSync: link.lastSync === null
      ? 'No sync since Home started'
      : `Last sync ${formats.moment(link.lastSync, now)}`,
    from: at(0),
    to: at(link.minutes.length - 1),
    minutes: link.minutes,
    summary: describeMinutes(link.minutes, at),
    someUnknown: link.minutes.includes('unknown'),
  };
  const since = formats.moment(link.since, now);
  if (link.state === 'down') {
    return {
      look: link.retrying ? 'retry' : 'down',
      title: link.retrying ? 'Reconnecting' : 'The link is down',
      status: `Disconnected since ${since}`,
      record,
    };
  }
  const returned = link.minutes.includes('down');
  const waits = context.certificate === 'waiting' ||
    context.certificate === 'failed';
  return {
    look: 'linked',
    title: waits || !link.inSync
      ? 'The link is up'
      : returned
      ? 'Back in sync'
      : 'Everything is in sync',
    status: returned ? `Reconnected at ${since}` : 'Connected',
    record,
  };
}

export const problemWords: Record<
  LinkProblem,
  { title: string; text: string }
> = {
  'storage-full': {
    title: 'The public server is out of space',
    text:
      'New changes cannot be saved there. Changes waiting to reach Home are safe. Make space on that machine.',
  },
  version: {
    title: 'The two servers need the same version',
    text:
      'Update Altay at home and on the public server. Until then both keep serving apps, but changes do not cross.',
  },
  refused: {
    title: 'The public server does not accept this Home',
    text: 'Remove the pairing and pair a fresh public server.',
  },
  failed: {
    title: 'The link has stopped',
    text:
      'The public server gave an answer that Home does not understand. Restart Altay on both machines.',
  },
  'false-marks': {
    title: 'The public server sent false information',
    text:
      'It sent removals or changes in the name of Home that Home never made. Home did not use them. Somebody may have access to that machine: remove the pairing and pair a fresh public server.',
  },
};
