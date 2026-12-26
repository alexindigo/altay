import { createSignal, For, onCleanup, Show } from 'solid-js';
import type {
  Device,
  DeviceKind,
  DeviceSetup,
  MyDeviceView,
  Removal,
} from '../../../src/admin/types.ts';
import { deviceApp } from '../client/format.ts';
import { address } from '../client/routes.ts';
import { Confirmation } from '../components/Confirmation.tsx';
import { Connection, ConnectionChoices } from '../components/Connection.tsx';
import { Field, Fields, Form, Outcome, Select } from '../components/Form.tsx';
import { Heading, Section } from '../components/Heading.tsx';
import { Link } from '../components/Link.tsx';
import { Empty, Notice } from '../components/Notice.tsx';
import { Disclosure, Panel } from '../components/Panel.tsx';
import { Roster, type RosterDevice } from '../components/Roster.tsx';
import { Row } from '../components/Row.tsx';
import { AccessRows } from '../components/Sharing.tsx';
import {
  type Application,
  Ready,
  useApplication,
  useGo,
  useResource,
  useTask,
} from './support.tsx';

const text = {
  title: 'Devices',
  add: 'Add a device',
  connected: 'Connected devices',
  seenAtHome: 'Last seen at home',
  neverSeen: 'Not yet',
  own: 'Each device has its own password',
  ownText:
    'Remove a lost device to stop future syncs. This does not erase copies on it.',
  none: 'No devices yet',
  noneText:
    'Connect a phone or computer to use family calendars and contacts in the apps you already have.',
  pending: (name: string) => `${name} / Removal pending`,
  pendingText: (name: string, when: string) =>
    `Removed at home at ${when}. The public server, which keeps phones in sync away from home, has not confirmed the removal. ${name} may still connect there.`,
  pendingLink: 'See link status',
  undo: 'Can I undo a removal?',
  undoText:
    'No. Altay will finish the removal when the link returns. Add the device as a new one if you need it again.',
  wait: 'Wait for the certificate',
  waitText:
    'Phones cannot check yet that they connect to the right server. A new device can be added as soon as Home has a valid certificate.',
  waitLink: 'See certificate',
  who: 'Who will use it?',
  person: 'Family member',
  name: 'Device name (optional)',
  nameHint: "Leave blank to use the person's name and device type.",
  choose: 'Choose the app or device',
  leave: {
    title: 'Close this setup?',
    text:
      'The device password is shown only now. Without it, the device has to be removed and added again.',
    leave: 'Close setup',
  },
  added: (name: string) => `${name} was added.`,
  remove: 'Remove device',
  seen: 'Last seen',
  viewPerson: 'View person',
  uses: 'What this device can use',
  usesNothing: 'Nothing is shared with its owner yet.',
  deviceName: 'Device name',
  save: 'Save name',
  saved: 'Saved. The device goes on syncing.',
  removeTitle: (name: string) => `Remove ${name}?`,
  removeText:
    'The device will stop syncing at home immediately. The public server, which syncs phones away from home, must receive the removal too. Saved copies on the device stay there. To reconnect, add it as a new device.',
  removed: (name: string) => `${name} was removed.`,
};

export function seenWords(at: number | null, app: Application): string {
  return at === null ? text.neverSeen : app.formats.moment(at, app.now());
}

export function rosterOf(devices: Device[], app: Application): RosterDevice[] {
  return devices.map((device) => ({
    id: device.id,
    name: device.name,
    kind: device.kind,
    to: address('device', device.id),
    person: device.person.name,
    seen: seenWords(device.lastSeen, app),
  }));
}

export function NoDevices() {
  return (
    <Empty icon='devices' title={text.none} text={text.noneText}>
      <Link to={address('addDevice')} style='primary' icon='add'>
        {text.add}
      </Link>
    </Empty>
  );
}

export function Devices() {
  const app = useApplication();
  const list = useResource((call) => call('GET /devices'), { live: true });
  return (
    <Ready of={list}>
      {(data) => (
        <>
          <Heading title={text.title}>
            <Link to={address('addDevice')} style='primary' icon='add'>
              {text.add}
            </Link>
          </Heading>
          <PendingRemovals removals={data().removals} />
          <Section
            title={text.connected}
            tool={data().devices.length
              ? <small>{text.seenAtHome}</small>
              : undefined}
          >
            <Show when={data().devices.length} fallback={<NoDevices />}>
              <Roster devices={rosterOf(data().devices, app)} />
            </Show>
          </Section>
          <Show
            when={data().removals.length}
            fallback={<Notice title={text.own} text={text.ownText} />}
          >
            <Disclosure title={text.undo}>
              <p>{text.undoText}</p>
            </Disclosure>
          </Show>
        </>
      )}
    </Ready>
  );
}

function PendingRemovals(props: { removals: Removal[] }) {
  const app = useApplication();
  return (
    <For each={props.removals}>
      {({ name, removedAt }) => (
        <Notice
          tone='warn'
          title={text.pending(name)}
          text={text.pendingText(
            name,
            app.formats.moment(removedAt, app.now()),
          )}
          action={<Link to={address('server')}>{text.pendingLink}</Link>}
        />
      )}
    </For>
  );
}

export function AddDevice(props: { person: string }) {
  const app = useApplication();
  const go = useGo();
  const people = useResource((call) => call('GET /people'));
  const devices = useResource((call) => call('GET /devices'));
  const task = useTask();
  // Only here, in memory. It is gone with this page.
  const [setup, setSetup] = createSignal<DeviceSetup | null>(null);
  let picker!: HTMLDivElement;
  let left = false;

  const value = (name: string) =>
    picker.querySelector<HTMLInputElement>(`[name=${name}]`)?.value ?? '';

  async function add(kind: DeviceKind): Promise<void> {
    // From now on: the answer has the only copy of the password.
    app.navigation.protect(() => text.leave);
    const worked = await task.run(async () => {
      const made = await app.call('POST /devices', {
        body: { kind, person: value('person'), name: value('name').trim() },
      });
      if (!left) setSetup(made);
      app.announce(text.added(made.device.name));
    });
    if (!worked && !left) app.navigation.release();
  }

  function done(): void {
    const ticket = setup()?.profile?.split('/').pop();
    if (ticket) {
      app.call('DELETE /profiles/:ticket', { path: [ticket] }).catch(() => {
        // Home forgets it by itself soon.
      });
    }
    go(address('devices'));
  }

  /** The browser can bring back a page as it was: not with a password on it. */
  function returned(event: PageTransitionEvent): void {
    if (event.persisted) setSetup(null);
  }
  addEventListener('pageshow', returned);
  onCleanup(() => {
    left = true;
    app.navigation.release();
    removeEventListener('pageshow', returned);
  });

  return (
    <Show
      when={setup()}
      fallback={
        <Ready of={people}>
          {(everyone) => (
            <div id='connection-picker' ref={picker}>
              <Heading
                title={text.add}
                back={{ to: address('devices'), label: text.title }}
              />
              <Show when={devices.data()?.ready === false}>
                <Notice
                  tone='warn'
                  title={text.wait}
                  text={text.waitText}
                  action={<Link to={address('server')}>{text.waitLink}</Link>}
                />
              </Show>
              <Panel title={text.who}>
                <Fields>
                  <Select
                    label={text.person}
                    name='person'
                    value={props.person}
                    options={everyone().map(({ id, name }) => ({
                      value: id,
                      text: name,
                    }))}
                  />
                  <Field
                    label={text.name}
                    name='name'
                    hint={text.nameHint}
                    optional
                  />
                </Fields>
              </Panel>
              <Outcome
                done={null}
                problem={task.state().problem?.message ?? null}
              />
              <Section title={text.choose}>
                <ConnectionChoices
                  disabled={devices.data()?.ready === false}
                  busy={task.state().busy}
                  onChoose={(kind) => void add(kind)}
                />
              </Section>
            </div>
          )}
        </Ready>
      }
    >
      {(made) => (
        <Connection
          setup={made()}
          back={{ to: address('devices'), label: text.title }}
          profile={made().profile}
          onDone={done}
        />
      )}
    </Show>
  );
}

/** What everybody may see of a device: when it was seen, and what it can use. */
export function DeviceFacts(props: {
  device: MyDeviceView;
  /** Only for the admin, with the way to the sharing. */
  person?: Device['person'];
}) {
  const app = useApplication();
  const day = () => {
    const at = props.device.lastSeen;
    return at === null ? '' : app.formats.day(at, app.now());
  };
  return (
    <>
      <Panel title={deviceApp[props.device.kind]}>
        <Row
          icon='clock'
          title={text.seen}
          note={day()}
          value={props.device.lastSeen === null
            ? text.neverSeen
            : app.formats.time(props.device.lastSeen)}
        />
        <Show when={props.person}>
          {(person) => (
            <Row
              person={person().name}
              title={person().name}
              note={person().username}
              end={
                <Link to={address('person', person().id)}>
                  {text.viewPerson}
                </Link>
              }
            />
          )}
        </Show>
      </Panel>
      <Section title={text.uses}>
        <Show
          when={props.device.collections.length}
          fallback={<p>{text.usesNothing}</p>}
        >
          <AccessRows
            rows={props.device.collections}
            sharing={props.person
              ? ({ id }) => address('calendar', id)
              : undefined}
          />
        </Show>
      </Section>
    </>
  );
}

export function DevicePage(props: { id: string }) {
  const app = useApplication();
  const device = useResource((call) =>
    call('GET /devices/:device', { path: [props.id] })
  );
  const rename = useTask();
  return (
    <Ready of={device}>
      {(data) => (
        <>
          <Heading
            title={data().name}
            back={{ to: address('devices'), label: text.title }}
          >
            <Link to={address('removeDevice', props.id)} style='remove'>
              {text.remove}
            </Link>
          </Heading>
          <DeviceFacts device={data()} person={data().person} />
          <Panel title={text.deviceName}>
            <Form
              task={rename.state()}
              submit={text.save}
              onSubmit={(value) =>
                rename.run(async () => {
                  device.accept(
                    await app.call('PATCH /devices/:device', {
                      path: [props.id],
                      body: { name: value('name') },
                    }),
                  );
                  return text.saved;
                })}
            >
              <Field label='Name' name='name' value={data().name} />
            </Form>
          </Panel>
        </>
      )}
    </Ready>
  );
}

export function RemoveDevice(props: { id: string }) {
  const app = useApplication();
  const go = useGo();
  const device = useResource((call) =>
    call('GET /devices/:device', { path: [props.id] })
  );
  const task = useTask();
  function remove(name: string): void {
    void task.run(async () => {
      await app.call('DELETE /devices/:device', { path: [props.id] });
      app.announce(text.removed(name));
      go(address('devices'));
    });
  }
  return (
    <Ready of={device}>
      {(data) => (
        <Confirmation
          title={text.removeTitle(data().name)}
          back={{ to: address('device', props.id), label: data().name }}
          text={text.removeText}
          action={text.remove}
          task={task.state()}
          onConfirm={() => remove(data().name)}
        />
      )}
    </Ready>
  );
}
