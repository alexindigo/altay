// Are the copies together? What needs me? Who checked in?
import { For, Show } from 'solid-js';
import type { Attention, Overview } from '../../../src/admin/types.ts';
import { collectionNoun, duration, plural } from '../client/format.ts';
import { downWords, problemWords } from '../client/link.ts';
import { address } from '../client/routes.ts';
import { itemTitle } from '../client/versions.ts';
import { Outcome } from '../components/Form.tsx';
import { Heading, Section } from '../components/Heading.tsx';
import { Actions, Button, Link } from '../components/Link.tsx';
import { Notice } from '../components/Notice.tsx';
import { Disclosure } from '../components/Panel.tsx';
import { Roster } from '../components/Roster.tsx';
import { Row } from '../components/Row.tsx';
import { Status } from '../components/Status.tsx';
import { NoDevices, rosterOf } from './devices.tsx';
import { CheckNow, failedTitle, failedWords, useStatus } from './server.tsx';
import {
  type Application,
  Ready,
  track,
  useApplication,
  useGo,
  useResource,
  useTask,
} from './support.tsx';

const text = {
  title: 'Overview',
  aboutServer: 'About the public server',
  inSync:
    'Calendars and contacts match at home and away. Home checks every 5 minutes, and at once when something changes at home.',
  crossing: 'Changes are on their way between home and away.',
  notice: 'What might I notice?',
  noticeText:
    'A new calendar may not appear away from home yet. If you left before your phone refreshed, an event may disappear and come back later.',
  clear: 'Nothing needs attention',
  clearText: 'No conflicts or pending removals.',
  history: 'View history',
  more: (count: number) => `${count} more`,
  moreText: 'See all conflicts and edits.',
  moreLink: 'Conflicts',
  recent: 'Recent devices',
  allDevices: 'All devices',
  household: 'Household',
  people: 'People',
  only: (name: string) => `${name} / Admin`,
  members: (count: number) => plural(count, 'family member'),
  addPerson: 'Add a person',
  managePeople: 'Manage people',
  calendars: 'Calendars and address books',
  calendarsText: 'Events, tasks and contacts',
  manageSharing: 'Manage sharing',
  conflict: (title: string) => `Two versions of ${title}`,
  conflictClocks: (difference: number) =>
    `The server clocks differ by ${
      duration(difference)
    }. Check which time is right.`,
  conflictText: 'Check which version is right.',
  compare: 'Compare edits',
  refused: 'Edit not applied',
  refusedText: (time: string | null, title: string, from: string) =>
    `Altay kept ${
      time ? `the ${time} time` : 'an edit'
    } of ${title} from ${from}.`,
  someone: 'an app',
  viewEdit: 'View edit',
  unreadable: 'One edit could not be read',
  unreadableText: 'Home set it aside without changing the calendar.',
  details: 'View details',
  removal: (name: string) => `${name} / Removal pending`,
  removalText:
    'Removed at home. The public server, which syncs phones away from home, may still allow access until Home reaches it.',
  checkRemoval: 'Check removal',
  replaced: (name: string) => `${name} / New password not everywhere yet`,
  replacedText:
    'Set up again at home. The public server, which syncs phones away from home, gets the new password when Home reaches it. Until then the old one works there.',
  checkReplaced: 'Check devices',
  certificate: 'The certificate could not be renewed',
  server: 'Public server',
  full: 'Home has no room left',
  fullText:
    'New changes from phones are refused until there is room again. Deletions still work. Make space on the home machine, and this notice goes away by itself.',
  nameless: (noun: string) => `One ${noun} has lost its name`,
  namelessText:
    'Its content is still here, and phones keep what they have. But they cannot check for new calendars until it has a name again.',
  giveName: 'Give it a name',
  keys: 'The public server is not fully removed yet',
  keysText: (count: number) =>
    `${
      count === 1
        ? 'One calendar or address book is'
        : `${count} calendars or address books are`
    } not done. Altay goes on by itself, and this notice goes away.`,
  clocks: 'The server clocks differ',
  clocksText: (difference: number) =>
    `They are ${
      duration(difference)
    } apart. When two people change the same event, the wrong edit may win. Set both clocks.`,
  review: 'Home was restored',
  reviewText: 'Check the devices and what they can use.',
  reviewLink: 'Start review',
  paused: 'The restore is paused',
  pausedText: 'Something could not be opened. Altay needs your decision.',
  pausedLink: 'Decide',
  unexpected: 'Did you restore Home?',
  unexpectedText:
    'The public server has changes that Home does not know. That is normal if you put back a backup or a snapshot of the whole machine. If you did not, somebody else may be using the public server.',
  didRestore: 'Yes, I did',
  didNot: 'No',
};

type Words = {
  title: string;
  text: string;
  /** `null` when no page can help. */
  action: { to: string; label: string } | null;
};

/** What each kind of attention says, and where it leads. */
export function attentionWords(
  attention: Exclude<Attention, { kind: 'unexpected-restore' }>,
  formats: Application['formats'],
): Words {
  switch (attention.kind) {
    case 'home-full':
      return { title: text.full, text: text.fullText, action: null };
    case 'nameless': {
      const { id, contents } = attention.collection;
      return {
        title: text.nameless(collectionNoun(contents)),
        text: text.namelessText,
        action: { to: address('calendar', id), label: text.giveName },
      };
    }
    case 'keys':
      return {
        title: text.keys,
        text: text.keysText(attention.collections),
        action: null,
      };
    case 'conflict': {
      const difference = attention.clockDifference ?? 0;
      return {
        title: text.conflict(itemTitle(attention.item)),
        text: Math.abs(difference) > 60_000
          ? text.conflictClocks(difference)
          : text.conflictText,
        action: {
          to: address('conflict', attention.item.id),
          label: text.compare,
        },
      };
    }
    case 'refused': {
      const { item, time, device, person } = attention.edit;
      return {
        title: text.refused,
        text: text.refusedText(
          time && formats.eventTime(time),
          itemTitle(item),
          device?.name ?? person?.name ?? text.someone,
        ),
        action: { to: address('refused', item.id), label: text.viewEdit },
      };
    }
    case 'unreadable':
      return {
        title: text.unreadable,
        text: text.unreadableText,
        action: {
          to: address('unreadable', attention.edit.id),
          label: text.details,
        },
      };
    case 'removal': {
      const { name, again } = attention.removal;
      return {
        title: again ? text.replaced(name) : text.removal(name),
        text: again ? text.replacedText : text.removalText,
        action: {
          to: address('devices'),
          label: again ? text.checkReplaced : text.checkRemoval,
        },
      };
    }
    case 'certificate':
      return {
        title: attention.certificate.source === 'files'
          ? failedTitle(attention.certificate)
          : text.certificate,
        text: failedWords(attention.certificate, formats.date),
        action: { to: address('server'), label: text.server },
      };
    case 'link':
      return {
        ...problemWords[attention.problem],
        action: { to: address('server'), label: text.server },
      };
    case 'clocks':
      return {
        title: text.clocks,
        text: text.clocksText(attention.clockDifference),
        action: { to: address('server'), label: text.server },
      };
    case 'recovery':
      return attention.state === 'review'
        ? {
          title: text.review,
          text: text.reviewText,
          action: { to: address('recovery'), label: text.reviewLink },
        }
        : {
          title: text.paused,
          text: text.pausedText,
          action: { to: address('recovery'), label: text.pausedLink },
        };
  }
}

export function OverviewPage() {
  const app = useApplication();
  const overview = useResource((call) => call('GET /overview'), { live: true });
  return (
    <Ready of={overview}>
      {(data) => {
        const isAsking = () =>
          data().attention.some(({ kind }) => kind === 'unexpected-restore');
        return (
          <>
            <Heading title={text.title}>
              <span class='dateline'>{app.formats.heading(data().now)}</span>
            </Heading>
            <Show when={isAsking()}>
              <RestoreQuestion />
            </Show>
            <LinkStatus
              overview={data()}
              onChecked={() => void overview.load()}
            />
            <Needs overview={data()} />
            <Section
              title={text.recent}
              tool={data().devices.length
                ? (
                  <Link to={address('devices')} after='next'>
                    {text.allDevices}
                  </Link>
                )
                : undefined}
            >
              <Show when={data().devices.length} fallback={<NoDevices />}>
                <Roster devices={rosterOf(data().devices, app)} />
              </Show>
            </Section>
            <Household people={data().people} />
          </>
        );
      }}
    </Ready>
  );
}

function LinkStatus(props: {
  overview: Overview;
  onChecked: () => void;
}) {
  const status = useStatus();
  return (
    <>
      <Status
        links={status(props.overview, {
          linked: true,
          first: !props.overview.devices.length,
        })}
        action={<CheckNow onChecked={props.onChecked} />}
        localAction={
          <Link to={address('server')} style='secondary' icon='server'>
            {text.aboutServer}
          </Link>
        }
      />
      {() => {
        const { link } = props.overview;
        if (link.state === 'none') return null;
        if (link.state === 'up') {
          return <p>{link.inSync ? text.inSync : text.crossing}</p>;
        }
        return (
          <>
            <p>
              {downWords(link)}
            </p>
            <Disclosure title={text.notice}>
              <p>{text.noticeText}</p>
            </Disclosure>
          </>
        );
      }}
    </>
  );
}

/**
 * Until it is answered the link waits, so it comes before everything else. "No" leads to the removal of the public
 * server, which can still be cancelled.
 */
function RestoreQuestion() {
  const app = useApplication();
  const go = useGo();
  const task = useTask();
  return (
    <>
      <Notice
        tone='warn'
        title={text.unexpected}
        text={text.unexpectedText}
        action={
          <Actions>
            <Button
              busy={task.state().busy}
              onPress={() =>
                void task.run(async () => {
                  await app.call('POST /recovery/confirm');
                  go(address('recovery'));
                })}
            >
              {text.didRestore}
            </Button>
            <Link to={address('unpairExposed')}>{text.didNot}</Link>
          </Actions>
        }
      />
      <Outcome
        done={null}
        problem={task.state().problem?.message ?? null}
      />
    </>
  );
}

/** Everything but the question about a restore, which has its own place. */
function Needs(props: { overview: Overview }) {
  const { formats } = useApplication();
  const more = () =>
    props.overview.attentionTotal - props.overview.attention.length;
  return (
    <Show
      when={props.overview.attention.length}
      fallback={
        <Show when={props.overview.devices.length}>
          <Notice
            tone='ok'
            title={text.clear}
            text={text.clearText}
            action={<Link to={address('conflicts')}>{text.history}</Link>}
          />
        </Show>
      }
    >
      <For each={props.overview.attention}>
        {(attention) => {
          if (attention.kind === 'unexpected-restore') return null;
          const words = attentionWords(attention, formats);
          return (
            <Notice
              // Nothing has to be done about an edit that was not applied.
              tone={attention.kind === 'refused' ? 'info' : 'warn'}
              title={words.title}
              text={words.text}
              action={words.action && (
                <Link to={words.action.to}>{words.action.label}</Link>
              )}
            />
          );
        }}
      </For>
      <Show when={more() > 0}>
        <Notice
          title={text.more(more())}
          text={text.moreText}
          action={<Link to={address('conflicts')}>{text.moreLink}</Link>}
        />
      </Show>
    </Show>
  );
}

function Household(props: { people: number }) {
  const session = track(useApplication().session.store);
  const me = () => {
    const now = session();
    return now.state === 'signed-in' ? now.person.name : '';
  };
  const alone = () => props.people === 1;
  return (
    <Section title={text.household}>
      <Row
        icon='people'
        title={text.people}
        note={alone() ? text.only(me()) : text.members(props.people)}
        end={
          <Link to={address(alone() ? 'addPerson' : 'people')}>
            {alone() ? text.addPerson : text.managePeople}
          </Link>
        }
      />
      <Row
        icon='calendars'
        title={text.calendars}
        note={text.calendarsText}
        end={<Link to={address('calendars')}>{text.manageSharing}</Link>}
      />
    </Section>
  );
}
