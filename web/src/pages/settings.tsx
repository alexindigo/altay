import { createSignal, For, Show } from 'solid-js';
import type {
  Installation,
  Link as LinkState,
} from '../../../src/admin/types.ts';
import { commandsFor } from '../client/commands.ts';
import { plural } from '../client/format.ts';
import { mistake } from '../client/api.ts';
import { address, type PageName } from '../client/routes.ts';
import { ConfirmDialog } from '../components/Confirmation.tsx';
import { Field, Fields, Form, Outcome } from '../components/Form.tsx';
import { Heading, Section } from '../components/Heading.tsx';
import type { IconName } from '../components/Icon.tsx';
import { Button, Link } from '../components/Link.tsx';
import { Notice } from '../components/Notice.tsx';
import { Panel } from '../components/Panel.tsx';
import { Row } from '../components/Row.tsx';
import {
  Ready,
  track,
  useApplication,
  useResource,
  useTask,
} from './support.tsx';

const text = {
  title: 'Settings',
  open: 'Open',
  noName: 'Not set',
  name: 'Public name',
  password: 'Web password',
  passwordNote: 'For signing in at home',
  browsers: 'Signed-in browsers',
  browsersNote: (count: number) =>
    count === 1 ? 'This browser only' : `${count} browsers`,
  conflicts: 'Conflicts',
  conflictsNote: (days: number) =>
    `Delete conflicts after ${plural(days, 'day')}`,
  deletion: 'Delete conflicts',
  automatic: 'Automatic deletion',
  days: 'Delete conflicts after (days)',
  daysHint:
    'Enter a whole number of days, starting at 1. Home counts from when it first received each conflict.',
  daysWrong: 'Use a whole number of days, at least 1.',
  deletionText:
    "Altay permanently deletes the version you didn't choose, even from history, and leaves the event as it is.",
  deletionNow:
    'Changes apply immediately. Shortening this time can delete older conflicts now. This cannot be undone. Unreadable edits are not affected.',
  saveChanges: 'Save changes',
  daysSaved: (days: number) =>
    `Saved. Conflicts are deleted after ${plural(days, 'day')}.`,
  viewConflicts: 'View conflicts',
  shorterTitle: (days: number) =>
    `Delete conflicts after ${plural(days, 'day')}?`,
  shorterText: (days: number) =>
    `Altay will permanently delete unchosen versions after ${
      plural(days, 'day')
    }. This applies immediately, also to those that are older. Events stay as they are.`,
  backup: 'Backup',
  backupNote: 'Save or restore Home',
  about: 'About Altay',
  aboutNote: 'Calendar and contacts server',
  away: 'Sync away from home',
  server: 'Public server',
  serverNote: 'Keeps phones in sync when you are away.',
  link: { none: 'Not set up', up: 'Connected', down: 'Disconnected' },
  manage: 'Manage',
  nameText:
    'Phones use this address everywhere. Your home network points it to Home. Outside, it points to the public server that syncs phones while you are away.',
  nameSource:
    'This name comes from your server settings file or environment. If you change it, update both addresses, the certificate and the accounts on your devices.',
  certificate: 'Check certificate',
  current: 'Current web password',
  next: 'New web password',
  repeat: 'Repeat web password',
  different: 'The two new passwords are not the same.',
  passwordText:
    'This password is for the website at home. Device passwords stay the same. Other browsers have to sign in again.',
  change: 'Change password',
  changed: 'Your web password was changed.',
  now: 'Active now',
  used: (when: string) => `Last used ${when}`,
  thisBrowser: 'This browser',
  signOut: 'Sign out',
  signOutOf: (name: string) => `Sign out of ${name}`,
  signedOut: (name: string) => `${name} was signed out.`,
  stay: 'Calendar apps stay connected',
  stayText:
    'Signing out here only ends a browser sign-in. Remove a device to stop its apps from syncing.',
  devices: 'Devices',
  back: 'Back up Home',
  backText:
    'Run this on the machine at home, with a new name each time. Altay can keep running while it saves. Then keep a copy on another machine.',
  backNote:
    'The copy has everything in it, so keep it where only you can open it. The public server needs no backup.',
  restore: 'Restore Home',
  restoreText:
    'Restoring replaces Home with the saved copy. Keep a backup of the current data first. Run the restore on the home machine. On a new machine, first bring the file to it: section 8 of the installation guide.',
  restoreNote:
    'Some events may be missing while changes come back. Check devices and access after every restore.',
  review: 'Review devices and access',
  aboutTitle: 'Altay at home',
  aboutText:
    'Altay keeps calendars, tasks and contacts on your own machine. Keep using Apple Calendar, Thunderbird or DAVx5 to make changes.',
  home: 'Home',
  version: 'Version',
  website: 'Website',
  websiteNote: 'Available at home only',
  signedInAs: (name: string) => `Signed in as ${name}`,
  connect: 'Connect a device',
  licenses: 'Licenses of included software',
};

const back = () => ({ to: address('settings'), label: text.title });

/** Name and username of the signed-in person. */
function useMe() {
  const session = track(useApplication().session.store);
  return () => {
    const now = session();
    return now.state === 'signed-in'
      ? {
        ...now.person,
        version: now.version,
        installation: now.installation,
      }
      : { name: '', username: '', version: '', installation: null };
  };
}

export function Settings() {
  const me = useMe();
  const server = useResource((call) => call('GET /server'));
  const browsers = useResource((call) => call('GET /my/sessions'));
  const settings = useResource((call) => call('GET /settings'));
  const rows = (): [PageName, string, string, IconName][] => [
    [
      'name',
      text.name,
      server.data() ? server.data()!.publicName ?? text.noName : '',
      'server',
    ],
    ['password', text.password, text.passwordNote, 'lock'],
    [
      'browsers',
      text.browsers,
      browsers.data() ? text.browsersNote(browsers.data()!.length) : '',
      'browser',
    ],
    [
      'conflictSettings',
      text.conflicts,
      settings.data() ? text.conflictsNote(settings.data()!.conflictDays) : '',
      'conflicts',
    ],
    ['backup', text.backup, text.backupNote, 'backup'],
    ['about', text.about, text.aboutNote, 'info'],
  ];
  return (
    <>
      <Heading title={text.title} />
      <Section title={me().name}>
        <For each={rows()} keyed={([page]) => page}>
          {(row) => (
            <Row
              icon={row()[3]}
              title={
                <Link to={address(row()[0])} style='inline'>{row()[1]}</Link>
              }
              note={row()[2]}
              end={
                <Link
                  to={address(row()[0])}
                  label={`${text.open} ${row()[1]}`}
                  after='go'
                >
                  {text.open}
                </Link>
              }
            />
          )}
        </For>
      </Section>
      <Section title={text.away}>
        <Row
          icon='server'
          title={text.server}
          note={text.serverNote}
          value={linkWord(server.data()?.link ?? null)}
          end={
            <Link
              to={address('server')}
              label={`${text.manage} ${text.server}`}
            >
              {text.manage}
            </Link>
          }
        />
      </Section>
    </>
  );
}

function linkWord(link: LinkState | null): string {
  return link ? text.link[link.state] : '';
}

export function PublicName() {
  const server = useResource((call) => call('GET /server'));
  return (
    <Ready of={server}>
      {(data) => (
        <>
          <Heading title={text.name} back={back()} />
          <Panel title={data().publicName ?? text.noName}>
            <p>{text.nameText}</p>
            <p>{text.nameSource}</p>
            <Link to={address('server')} style='secondary' icon='lock'>
              {text.certificate}
            </Link>
          </Panel>
        </>
      )}
    </Ready>
  );
}

/** For everybody: an admin finds it in the settings, a member in the account menu. */
export function Password(props: { member: boolean }) {
  const app = useApplication();
  const me = useMe();
  const task = useTask();
  return (
    <>
      <Heading
        title={text.password}
        back={props.member
          ? { to: address('myDevices'), label: 'My devices' }
          : back()}
      />
      <Panel title={`${me().name} / ${me().username}`}>
        <Form
          task={task.state()}
          submit={text.change}
          busy='Changing...'
          cancel={address(props.member ? 'myDevices' : 'settings')}
          clears
          onSubmit={async (value, form) => {
            const repeat = form.querySelector<HTMLInputElement>(
              '[name=confirm]',
            );
            await task.run(async () => {
              if (value('next') !== repeat?.value) {
                throw mistake('next', text.different);
              }
              await app.call('PUT /my/password', {
                body: { current: value('current'), next: value('next') },
              });
              return text.changed;
            });
          }}
        >
          <Field
            label={text.current}
            name='current'
            type='password'
            autocomplete='current-password'
          />
          <Fields>
            <Field
              label={text.next}
              name='next'
              type='password'
              autocomplete='new-password'
            />
            <Field
              label={text.repeat}
              name='confirm'
              type='password'
              autocomplete='new-password'
            />
          </Fields>
          <p>{text.passwordText}</p>
        </Form>
      </Panel>
    </>
  );
}

export function Browsers() {
  const app = useApplication();
  const browsers = useResource((call) => call('GET /my/sessions'));
  const me = useMe();
  const task = useTask();
  function signOut(id: string, name: string, current: boolean): void {
    void task.run(async () => {
      if (current) return await app.session.signOut();
      browsers.accept(
        await app.call('DELETE /my/sessions/:browser', { path: [id] }),
      );
      document.querySelector<HTMLElement>('h1')?.focus();
      return text.signedOut(name);
    });
  }
  return (
    <Ready of={browsers}>
      {(data) => (
        <>
          <Heading title={text.browsers} back={back()} />
          <Section title={me().name}>
            <For each={data()}>
              {({ id, name, lastUsed, current }) => (
                <Row
                  icon='browser'
                  title={name}
                  note={current
                    ? text.now
                    : text.used(app.formats.moment(lastUsed, app.now()))}
                  value={current ? text.thisBrowser : undefined}
                  end={
                    <Button
                      label={text.signOutOf(name)}
                      busy={task.state().busy}
                      onPress={() => signOut(id, name, current)}
                    >
                      {text.signOut}
                    </Button>
                  }
                />
              )}
            </For>
          </Section>
          <Outcome
            done={task.state().done}
            problem={task.state().problem?.message ?? null}
          />
          <Notice
            title={text.stay}
            text={text.stayText}
            action={<Link to={address('devices')}>{text.devices}</Link>}
          />
        </>
      )}
    </Ready>
  );
}

export function ConflictSettings() {
  const app = useApplication();
  const settings = useResource((call) => call('GET /settings'));
  const task = useTask();
  /** A shorter time, which has to be confirmed because it can delete at once. */
  const [shorter, setShorter] = createSignal<number | null>(null);

  async function save(conflictDays: number): Promise<void> {
    await task.run(async () => {
      settings.accept(
        await app.call('PUT /settings', { body: { conflictDays } }),
      );
      return text.daysSaved(conflictDays);
    });
    setShorter(null);
  }

  return (
    <Ready of={settings}>
      {(data) => (
        <>
          <Heading title={text.deletion} back={back()} />
          <Panel
            title={text.automatic}
            tool={<Link to={address('conflicts')}>{text.viewConflicts}</Link>}
          >
            <Form
              task={task.state()}
              submit={text.saveChanges}
              cancel={address('settings')}
              onSubmit={(value) => {
                const days = Number(value('conflictDays'));
                if (days < data().conflictDays) setShorter(days);
                else void save(days);
              }}
            >
              <Field
                label={text.days}
                name='conflictDays'
                type='number'
                value={String(data().conflictDays)}
                hint={text.daysHint}
                wrong={text.daysWrong}
              />
              <p>{text.deletionText}</p>
              <small>{text.deletionNow}</small>
            </Form>
          </Panel>
          <Show when={shorter()}>
            {(days) => (
              <ConfirmDialog
                title={text.shorterTitle(days())}
                text={text.shorterText(days())}
                action={text.saveChanges}
                danger
                task={task.state()}
                onConfirm={() => void save(days())}
                onClose={() => setShorter(null)}
              />
            )}
          </Show>
        </>
      )}
    </Ready>
  );
}

export function Backup() {
  const me = useMe();
  return (
    <>
      <Heading title={text.backup} back={back()} />
      <Panel title={text.back}>
        <p>{text.backText}</p>
        <Commands installation={me().installation} of='backup' />
        <small>{text.backNote}</small>
      </Panel>
      <Panel title={text.restore}>
        <p>{text.restoreText}</p>
        <Commands installation={me().installation} of='restore' />
        <p>{text.restoreNote}</p>
        <Link to={address('recovery')} style='secondary'>{text.review}</Link>
      </Panel>
    </>
  );
}

function Commands(
  props: { installation: Installation | null; of: 'backup' | 'restore' },
) {
  return (
    <For
      each={commandsFor(props.installation)}
      keyed={({ where }) => where}
    >
      {(one) => (
        <>
          <small>{one().where}</small>
          <code>{one()[props.of]}</code>
        </>
      )}
    </For>
  );
}

export function About() {
  const me = useMe();
  const server = useResource((call) => call('GET /server'));
  return (
    <>
      <Heading title={text.about} back={back()} />
      <Panel title={text.aboutTitle}>
        <p>{text.aboutText}</p>
        <Row
          icon='home'
          title={text.home}
          note={server.data()?.publicName ?? undefined}
          value={`${text.version} ${me().version}`}
        />
        <Row
          icon='lock'
          title={text.website}
          note={text.websiteNote}
          value={text.signedInAs(me().name)}
        />
        <Link to={address('devices')} style='secondary' icon='devices'>
          {text.connect}
        </Link>
        <a class='inline' href='third-party-licenses.txt' target='_blank'>
          {text.licenses}
        </a>
      </Panel>
    </>
  );
}
