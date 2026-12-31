// What the state of the link means, in words. Home's own observations, never what devices do.
import type {
  Certificate,
  Link,
  LinkProblem,
  LinkWaits,
  Minute,
  Timestamp,
} from '../../../src/admin/types.ts';
import type { Formats } from './format.ts';

const MINUTE = 60_000;

export type LinkView = {
  /** `first`: Home has not been there yet, so nothing is known. `waits`: the server answers, but something has to be done. */
  look: 'local' | 'linked' | 'first' | 'waits' | 'down' | 'retry';
  title: string;
  status: string;
  /** Nothing below the shore when there is no public server. */
  record: {
    /** What matters most about the check-ins: the next one, or while the server is out of reach the last good one. */
    first: string;
    second: string | null;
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
  if (!notUp.length) return 'In order throughout.';
  return notUp.map(({ kind, from, to }) => {
    const what = kind === 'down' ? 'Out of reach' : 'No reading';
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
  const isDown = link.state === 'down';
  const next = link.nextCheck === null
    ? null
    : `Next ${isDown ? 'try' : 'check'} at ${formats.time(link.nextCheck)}`;
  const last = link.lastSync === null
    ? 'No check since Home started'
    : `Last check ${formats.moment(link.lastSync, now)}`;
  const record = {
    first: isDown ? last : next ?? last,
    // While somebody has to act, the next try means nothing.
    second: isDown && link.waits === null ? next : null,
    from: at(0),
    to: at(link.minutes.length - 1),
    minutes: link.minutes,
    summary: describeMinutes(link.minutes, at),
    someUnknown: link.minutes.includes('unknown'),
  };
  const since = `Since ${formats.moment(link.since, now)}`;
  if (link.waits !== null) {
    return {
      look: 'waits',
      title: waitWords[link.waits].title,
      status: since,
      record,
    };
  }
  if (isDown) {
    const answered = answeredTitle(link);
    return {
      look: link.checking ? 'retry' : answered ? 'waits' : 'down',
      title: answered ?? 'The public server cannot be reached',
      status: link.checking ? 'Trying now' : since,
      record,
    };
  }
  const waits = context.certificate === 'waiting' ||
    context.certificate === 'failed';
  return {
    look: link.lastSync === null ? 'first' : 'linked',
    title: link.lastSync === null
      ? 'The first check is under way'
      : !link.inSync
      ? 'Changes are on their way'
      : waits
      ? 'The public server answers'
      : link.minutes.includes('down')
      ? 'Back in sync'
      : 'Everything is in sync',
    status: link.checking ? 'Checking now' : checkedAgo(link.lastSync, now),
    record,
  };
}

/** `null`: never. */
function checkedAgo(last: Timestamp | null, now: Timestamp): string {
  if (last === null) return 'Not checked yet';
  const minutes = Math.floor((now - last) / MINUTE);
  if (minutes < 1) return 'Checked just now';
  return `Checked ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
}

export const problemWords: Record<
  LinkProblem,
  {
    title: string;
    text: string;
    /** What the state says while nothing crosses, if the public server has answered. Without it, it is out of reach. */
    answered?: string;
  }
> = {
  'storage-full': {
    title: 'The public server is out of space',
    text:
      'New changes cannot be saved there. Changes waiting to reach Home are safe. Make space on that machine.',
    answered: 'Syncing waits for space on the public server',
  },
  version: {
    title: 'Update Altay',
    text:
      'Bring it to the same version at home and on the public server. Until then both keep serving apps, but changes do not cross.',
    answered: 'The two servers need the same version of Altay',
  },
  refused: {
    title: 'The public server does not accept this Home',
    text: 'Remove the pairing and pair a fresh public server.',
    answered: 'The public server has to be paired again',
  },
  'no-address': {
    title: 'Home needs the address of the public server',
    text:
      'Home has only the public name, and in your home network that name leads to Home itself. Enter the address that you entered for it in the public DNS.',
  },
  'wrong-server': {
    title: 'Another server answers',
    text:
      'It is not the public server that Home was paired with, so Home sends it nothing. Check the address. If you have set the public server up again, remove the pairing and pair it.',
  },
  failed: {
    title: 'The two servers do not understand each other',
    text:
      'The public server gave an answer that Home does not understand. Restart Altay on both machines.',
    answered: 'The two servers are not syncing',
  },
  'false-marks': {
    title: 'Home ignored something from the public server',
    text:
      'It sent removals or changes that Home never made, and Home did not use them. Somebody may have access to that machine: remove the pairing and pair a fresh public server.',
    answered: 'The two servers are not syncing',
  },
};

/** Of a link that is down, although the public server has answered at the last try. A problem can be known for longer. */
function answeredTitle({ problem, unanswered }: Paired): string | undefined {
  return problem === null || unanswered
    ? undefined
    : problemWords[problem].answered;
}

/** Below the state of a link that is down: what still works, and what happens next. */
export function downWords(link: Paired): string {
  const { waits, checking, nextCheck } = link;
  if (waits !== null) return waitWords[waits].text;
  const now = answeredTitle(link) !== undefined
    ? 'Home still works, but changes do not go between home and away.'
    : 'Home still works. Phones can send edits, but some calendars may not refresh until the public server can be reached again.';
  const next = checking
    ? 'Altay is trying to reach the public server now.'
    : nextCheck === null
    ? null
    : 'Altay tries again by itself.';
  return next === null ? now : `${now} ${next}`;
}

/** The public server answers, so nobody says that it is out of reach. */
export const waitWords: Record<
  LinkWaits,
  {
    title: string;
    text: string; /** On another page than the overview. */
    ask: string;
  }
> = {
  answer: {
    title: 'Syncing waits for your answer',
    text:
      'Home still works. Changes go between home and away again when you have answered.',
    ask: 'The overview has a question for you',
  },
  decision: {
    title: 'Syncing waits for your decision',
    text:
      'Home still works. Changes go between home and away again when you have decided.',
    ask: 'The overview needs a decision from you',
  },
  space: {
    title: 'Syncing waits for space at Home',
    text:
      'Changes from away come home when there is space again on the home machine. Until then they are safe on the public server.',
    ask: 'Home has no room left',
  },
};

export type Paired = Exclude<Link, { state: 'none' }>;

export type LinkNotice = {
  title: string;
  text: string;
  /** Where to do something about it: another address can be the answer, or the overview asks. */
  leadsTo: 'serverAddress' | 'home' | null;
};

/** Where Home connects, for people. `null` while it has no address. */
export function placeWords(
  { address, port }: Pick<Paired, 'address' | 'port'>,
): string | null {
  return address === null ? null : `${address}, port ${port}`;
}

/** What is wrong with the link, for the page of the public server. */
export function linkNotice(link: Link): LinkNotice | null {
  if (link.state === 'none') return null;
  const { problem, waits } = link;
  const place = placeWords(link);
  if (waits !== null) {
    const { ask: title, text } = waitWords[waits];
    return { title, text, leadsTo: 'home' };
  }
  if (problem !== null) {
    const isAboutAddress = problem === 'no-address' ||
      problem === 'wrong-server';
    const { title, text } = problemWords[problem];
    return {
      title,
      text: problem === 'wrong-server'
        ? `Home connects to ${place}. ${text}`
        : text,
      leadsTo: isAboutAddress ? 'serverAddress' : null,
    };
  }
  if (!link.unanswered) return null;
  return {
    title: 'The public server does not answer',
    text:
      `Home tries ${place}. Check that the server is on, that Altay runs there, and that its firewall lets this port through. If it has a new address, change it here.`,
    leadsTo: 'serverAddress',
  };
}

/** Why pairing did not work, when it is about the way to the server. `port` is `null` when the code does not say it. */
export function pairingWords(
  code: 'server_unreachable' | 'wrong_server',
  address: string,
  port: number | null,
): { title: string; text: string } {
  const place = port === null ? address : `${address}, port ${port}`;
  return code === 'wrong_server'
    ? {
      title: 'Another server answers at this address',
      text:
        `The server at ${place} did not make this code. Check the address, or get a fresh code from the public server.`,
    }
    : {
      title: 'The public server does not answer',
      text:
        `Home tried ${place}. Check the address, that Altay runs there, and that the firewall of the server lets ${
          port === null ? 'port 8443' : 'this port'
        } through.`,
    };
}
