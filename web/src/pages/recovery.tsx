// After a restore. The results are read from Home; nothing is worked out here from what the rows say.
import { createSignal, For, Show } from 'solid-js';
import type {
  AccessDifference,
  DeviceView,
  LostCollection,
  Recovery,
} from '../../../src/admin/types.ts';
import { accessWords, deviceAccess, grantable } from '../client/access.ts';
import {
  collectionNoun,
  contentsName,
  firstName,
  plural,
} from '../client/format.ts';
import { address } from '../client/routes.ts';
import { ConfirmDialog } from '../components/Confirmation.tsx';
import { Acknowledge, Form } from '../components/Form.tsx';
import { Heading, Section } from '../components/Heading.tsx';
import { Actions, Button, Link } from '../components/Link.tsx';
import { Empty, Notice } from '../components/Notice.tsx';
import { Panel } from '../components/Panel.tsx';
import { deviceIcon } from '../components/Roster.tsx';
import { Row } from '../components/Row.tsx';
import {
  keepFocus,
  Ready,
  useApplication,
  useGo,
  useResource,
  useTask,
} from './support.tsx';

const text = {
  title: 'Check devices and access',
  settings: 'Settings',
  none: 'Nothing to review',
  noneText: 'Home has not been restored, or the review is finished.',
  restored: (date: string) => `Home was restored from ${date}`,
  restoredUnknown: 'Home was put back to an earlier state',
  old: 'This backup is over 180 days old. Deleted items may reappear. ',
  lost:
    'Changes since the backup are lost unless they reached the public server that syncs phones away from home.',
  waiting: 'Changes from the public server are still coming back',
  waitingText:
    'Access differences appear here when that is done. Finish the review after that.',
  deletions: 'What was deleted since the backup stays deleted',
  deletionsOld: 'Most of what was deleted since the backup stays deleted',
  deletionsText: (old: boolean) =>
    `The public server sends the deletions${
      old ? ' of the last 180 days' : ''
    } again. A single event can be restored from its history. To get everything back, end the pairing on the public server first, restore the backup again, remove the public server here, and pair again.`,
  history: 'View history',
  unpaired: 'This backup has no public server',
  unpairedText:
    'If you had one to keep phones in sync away from home, it has to be paired again.',
  unpairedLink: 'Pair again',
  devices: 'Check every device',
  devicesText:
    'A device you removed may have access again. Remove it again if it should no longer connect.',
  remove: 'Remove',
  lostDevices: (count: number) => plural(count, 'device'),
  lostText: 'Added after the backup. Home no longer knows the name.',
  removed: 'Removed',
  addAgain: 'Add again',
  differences: 'Access differences',
  differencesText:
    'Altay chose the more limited access when the records disagreed. Review each difference before granting access again.',
  difference: ({ collection, person, backup, away }: AccessDifference) =>
    `${collection.name} / ${firstName(person.name)} / Backup: ${
      accessWords(backup)
    } / Away: ${accessWords(away)}`,
  now: (words: string) => `Now: ${words}`,
  allow: { read: 'Allow viewing', write: 'Allow changes' },
  allowTitle: (name: string) => `Give ${name} access again?`,
  allowText: (
    { person, collection }: AccessDifference,
    access: 'read' | 'write',
  ) =>
    `${firstName(person.name)} ${accessWords(access)} ${
      access === 'write' ? 'events and contacts in ' : ''
    }${collection.name} again, on all their devices.`,
  allowed: (name: string) => `${name} has access again.`,
  accept: 'I checked all devices and their access.',
  finish: 'Finish review',
  finished: 'The review is finished.',
  paused: 'Restore paused',
  pausedNotice: (count: number) =>
    count === 1
      ? 'A calendar could not be opened'
      : `${count} calendars could not be opened`,
  pausedText:
    'Home kept the contents separate and paused the restore. They cannot be read with the information in this backup.',
  nameless: 'Name unavailable',
  newer: (it: string) =>
    `Try a more recent Home backup first. Continuing without ${it} means accepting the loss. You can create new ones later, but that will not bring back what was in them.`,
  acceptLoss: (count: number) =>
    count === 1
      ? 'I accept the loss of this calendar.'
      : `I accept the loss of these ${count} calendars.`,
  goOn: (count: number) =>
    count === 1 ? 'Continue without calendar' : 'Continue without calendars',
  backup: 'Backup',
  repair: 'Pair again',
  repairNotice: 'This backup predates pairing',
  repairText:
    'The public server syncs phones away from home. Home no longer has what it needs to reconnect. Changes that never reached this backup cannot be recovered by pairing again.',
  repairPanel: 'Reconnect phones away from home',
  repairHow:
    'Start a fresh public server and pair it. The old one still belongs to the pairing that is lost. Do not restore a copy of the public server.',
  pair: 'Pair a server',
};

export function RecoveryPage() {
  const recovery = useResource((call) => call('GET /recovery'));
  return (
    <Ready of={recovery}>
      {(data) => (
        <Show
          when={data().state !== 'none'}
          fallback={
            <>
              <Heading
                title={text.title}
                back={{ to: address('settings'), label: text.settings }}
              />
              <Empty icon='ok' title={text.none} text={text.noneText} />
            </>
          }
        >
          <Show
            when={data().state === 'paused'}
            fallback={
              <Review
                review={data() as Recovery & { state: 'review' }}
                onChange={recovery.accept}
                reload={recovery.load}
              />
            }
          >
            <Paused
              paused={data() as Recovery & { state: 'paused' }}
              onChange={recovery.accept}
            />
          </Show>
        </Show>
      )}
    </Ready>
  );
}

type Changed = (recovery: Recovery) => void;

function Review(props: {
  review: Recovery & { state: 'review' };
  onChange: Changed;
  reload(): Promise<void>;
}) {
  const app = useApplication();
  const go = useGo();
  const finish = useTask();
  const grant = useTask();
  const [granting, setGranting] = createSignal<AccessDifference | null>(null);

  async function allow(difference: AccessDifference): Promise<void> {
    const access = grantable(difference);
    if (!access) return;
    const worked = await grant.run(async () => {
      await app.call('PUT /collections/:id/shares/:person', {
        path: [difference.collection.id, difference.person.id],
        body: { access },
      });
      await props.reload();
    });
    if (!worked) return;
    setGranting(null);
    app.announce(text.allowed(difference.person.name));
    keepFocus();
  }

  return (
    <>
      <Heading
        title={text.title}
        back={{ to: address('settings'), label: text.settings }}
      />
      <Notice
        tone='warn'
        title={props.review.backupAt === null
          ? text.restoredUnknown
          : text.restored(app.formats.date(props.review.backupAt))}
        text={(props.review.old ? text.old : '') + text.lost}
      />
      <Show
        when={props.review.paired}
        fallback={
          <Notice
            title={text.unpaired}
            text={text.unpairedText}
            action={<Link to={address('repair')}>{text.unpairedLink}</Link>}
          />
        }
      >
        <Notice
          title={props.review.old ? text.deletionsOld : text.deletions}
          text={text.deletionsText(props.review.old)}
          action={<Link to={address('conflicts')}>{text.history}</Link>}
        />
      </Show>
      <Show when={props.review.waiting}>
        <Notice
          title={text.waiting}
          text={text.waitingText}
          action={
            <Button onPress={() => void props.reload()}>Check again</Button>
          }
        />
      </Show>
      <Section title={text.devices}>
        <p>{text.devicesText}</p>
        <For each={props.review.devices}>
          {(device) => <ReviewedDevice device={device} />}
        </For>
        <Show when={props.review.lostDevices}>
          <Row
            icon='phone'
            title={text.lostDevices(props.review.lostDevices)}
            note={text.lostText}
            value={text.removed}
            end={<Link to={address('addDevice')}>{text.addAgain}</Link>}
          />
        </Show>
      </Section>
      <Show when={props.review.differences.length}>
        <Section title={text.differences}>
          <p>{text.differencesText}</p>
          <For each={props.review.differences}>
            {(difference) => {
              const access = grantable(difference);
              return (
                <Row
                  icon={deviceIcon[difference.device.kind]}
                  title={difference.device.name}
                  note={text.difference(difference)}
                  value={text.now(accessWords(difference.now))}
                  end={access
                    ? (
                      <Button
                        label={`${
                          text.allow[access]
                        } in ${difference.collection.name} for ${difference.person.name}`}
                        onPress={() => setGranting(difference)}
                      >
                        {text.allow[access]}
                      </Button>
                    )
                    : undefined}
                />
              );
            }}
          </For>
        </Section>
      </Show>
      <Form
        task={finish.state()}
        submit={text.finish}
        busy='Finishing...'
        onSubmit={() =>
          finish.run(async () => {
            await app.call('POST /recovery/finish');
            app.announce(text.finished);
            go(address('home'));
          })}
      >
        <Acknowledge>{text.accept}</Acknowledge>
      </Form>
      <Show when={granting()}>
        {(difference) => (
          <ConfirmDialog
            title={text.allowTitle(difference().person.name)}
            text={text.allowText(
              difference(),
              grantable(difference()) ?? 'read',
            )}
            action={text.allow[grantable(difference()) ?? 'read']}
            task={grant.state()}
            onConfirm={() => void allow(difference())}
            onClose={() => {
              grant.clear();
              setGranting(null);
            }}
          />
        )}
      </Show>
    </>
  );
}

function ReviewedDevice(props: { device: DeviceView }) {
  const access = () => deviceAccess(props.device.collections);
  return (
    <Row
      icon={deviceIcon[props.device.kind]}
      title={
        <Link to={address('device', props.device.id)} style='inline'>
          {props.device.name}
        </Link>
      }
      note={access().note}
      value={access().value}
      end={
        <Link
          to={address('removeDevice', props.device.id)}
          style='secondary'
          label={`${text.remove} ${props.device.name}`}
        >
          {text.remove}
        </Link>
      }
    />
  );
}

function lostName({ name, contents }: LostCollection): string {
  return [
    contents ? contentsName(contents) : 'Calendar or address book',
    name ?? text.nameless,
  ].join(' / ');
}

function Paused(props: {
  paused: Recovery & { state: 'paused' };
  onChange: Changed;
}) {
  const app = useApplication();
  const task = useTask();
  const count = () => props.paused.unrecoverable.length;
  return (
    <>
      <Heading
        title={text.paused}
        back={{ to: address('settings'), label: text.settings }}
      />
      <Notice
        tone='warn'
        title={text.pausedNotice(count())}
        text={text.pausedText}
      />
      <Panel title={text.goOn(count())}>
        <Form
          task={task.state()}
          submit={text.goOn(count())}
          busy='Continuing...'
          style='danger'
          cancel={address('backup')}
          onSubmit={() =>
            task.run(async () => {
              props.onChange(
                await app.call('POST /recovery/accept-loss', {
                  body: {
                    collections: props.paused.unrecoverable.map(({ id }) => id),
                  },
                }),
              );
            })}
        >
          <div>
            <For each={props.paused.unrecoverable}>
              {(collection) => (
                <Row icon='calendars' title={lostName(collection)} />
              )}
            </For>
          </div>
          <p>
            {text.newer(
              count() === 1
                ? `this ${
                  collectionNoun(
                    props.paused.unrecoverable[0].contents ?? ['events'],
                  )
                }`
                : 'them',
            )}
          </p>
          <Acknowledge>{text.acceptLoss(count())}</Acknowledge>
        </Form>
      </Panel>
    </>
  );
}

export function Repair() {
  return (
    <>
      <Heading
        title={text.repair}
        back={{ to: address('recovery'), label: text.title }}
      />
      <Notice tone='warn' title={text.repairNotice} text={text.repairText} />
      <Panel title={text.repairPanel}>
        <p>{text.repairHow}</p>
        <Actions>
          <Link to={address('pair')} style='primary' icon='server'>
            {text.pair}
          </Link>
        </Actions>
      </Panel>
    </>
  );
}
