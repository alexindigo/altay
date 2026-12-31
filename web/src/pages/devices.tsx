import { createSignal, For, Show } from 'solid-js';
import type {
  Device,
  DeviceKind,
  DeviceSetup,
  MyDevicePage,
  Removal,
} from '../../../src/admin/types.ts';
import { deviceApp } from '../client/format.ts';
import { unseenWords } from '../client/progress.ts';
import { address } from '../client/routes.ts';
import { Confirmation, ConfirmDialog } from '../components/Confirmation.tsx';
import { ConnectionChoices } from '../components/Connection.tsx';
import { Field, Fields, Form, Outcome, Select } from '../components/Form.tsx';
import { Heading, Section } from '../components/Heading.tsx';
import { Button, Link } from '../components/Link.tsx';
import { Empty, Notice } from '../components/Notice.tsx';
import { Disclosure, Panel } from '../components/Panel.tsx';
import { Roster, type RosterDevice } from '../components/Roster.tsx';
import { Row } from '../components/Row.tsx';
import { AccessRows } from '../components/Sharing.tsx';
import { DeviceOrSetup, useHandOut } from './connect.tsx';
import {
  type Application,
  followUnseen,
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
  neverSeen: 'Not yet',
  own: 'Lost a device?',
  ownText:
    'Remove it here, and it stops syncing. This does not erase copies on it.',
  none: 'No devices yet',
  noneText:
    'Connect a phone or computer to use family calendars and contacts in the apps you already have.',
  pending: (name: string) => `${name} / Removal pending`,
  pendingText: (name: string, when: string) =>
    `Removed at home at ${when}. The public server, which keeps phones in sync away from home, has not confirmed the removal. ${name} may still connect there.`,
  replaced: (name: string) => `${name} / New password not everywhere yet`,
  replacedText: (when: string) =>
    `Set up again at ${when}. The public server, which keeps phones in sync away from home, has not heard of it yet. Until then the new password works only at home, and the old one still works away.`,
  pendingLink: 'See link status',
  undo: 'Can I undo a removal?',
  undoText:
    'No. Altay will finish the removal when Home reaches the public server. Add the device as a new one if you need it again.',
  wait: 'Wait for the certificate',
  waitText: 'A new device can be added as soon as Home has a certificate.',
  waitLink: 'See certificate',
  who: 'Who will use it?',
  person: 'Family member',
  name: 'Device name (optional)',
  nameHint: "Leave blank to use the person's name and device type.",
  choose: 'Choose the app or device',
  added: (name: string) => `${name} was added.`,
  nowSeen: 'Connected',
  nowSeenText: 'This device has signed in. It is ready to use.',
  again: 'Set up again',
  againTitle: (name: string) => `Set up ${name} again?`,
  againText:
    'It gets a new password. The old one stops working at home immediately, and at the public server as soon as it hears of it.',
  againUnheard:
    'Home does not sync with the public server now. If the device is already in use away from home, it stops syncing until you have set it up again.',
  againLoaded:
    'It gets a new password. The profile that was loaded stops working, also if it is installed already.',
  againDone: (name: string) => `${name} has a new password.`,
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
              ? <small>{text.seen}</small>
              : undefined}
          >
            <Show when={data().devices.length} fallback={<NoDevices />}>
              <Roster devices={rosterOf(data().devices, app)} />
            </Show>
          </Section>
          <Show
            when={data().removals.some(({ again }) => !again)}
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
      {({ name, removedAt, again }) => (
        <Notice
          tone='warn'
          title={again ? text.replaced(name) : text.pending(name)}
          text={again
            ? text.replacedText(app.formats.moment(removedAt, app.now()))
            : text.pendingText(name, app.formats.moment(removedAt, app.now()))}
          action={<Link to={address('server')}>{text.pendingLink}</Link>}
        />
      )}
    </For>
  );
}

export function AddDevice(props: { person: string }) {
  const app = useApplication();
  const people = useResource((call) => call('GET /people'));
  const devices = useResource((call) => call('GET /devices'));
  const { task, begin } = useHandOut('admin');
  let picker!: HTMLDivElement;

  const value = (name: string) =>
    picker.querySelector<HTMLInputElement>(`[name=${name}]`)?.value ?? '';

  function add(kind: DeviceKind): void {
    const body = { kind, person: value('person'), name: value('name').trim() };
    void begin(() => app.call('POST /devices', { body }), text.added);
  }

  return (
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
            problem={task().problem?.message ?? null}
          />
          <Section title={text.choose}>
            <ConnectionChoices
              disabled={devices.data()?.ready === false}
              busy={task().busy}
              onChoose={add}
            />
          </Section>
        </div>
      )}
    </Ready>
  );
}

/** For a device that Home has never seen: the page with its password is closed. Or it has signed in just now. */
export function Unconnected(props: {
  device: MyDevicePage;
  busy: boolean;
  problem: string | null;
  onAgain(): void;
}) {
  const app = useApplication();
  const [asks, setAsks] = createSignal(false);
  const again = () => {
    setAsks(false);
    props.onAgain();
  };
  const loaded = () => props.device.profile?.loaded ?? null;
  const question = () => {
    const { link } = props.device;
    if (link === 'none') return text.againLoaded;
    return link === 'down'
      ? `${text.againText} ${text.againUnheard}`
      : text.againText;
  };
  const words = () =>
    unseenWords(props.device, (at) => app.formats.moment(at, app.now()));
  return (
    <Show
      when={props.device.lastSeen === null}
      fallback={
        <Show when={loaded() !== null}>
          <Notice tone='ok' title={text.nowSeen} text={text.nowSeenText} />
        </Show>
      }
    >
      <Notice
        title={words().title}
        text={words().text}
        action={
          <Button
            // Who has just loaded the profile has something better to do.
            style={loaded() === null ? 'primary' : 'secondary'}
            busy={props.busy}
            // Without a public server and without a profile nothing can be in use, so there is nothing to ask.
            onPress={() =>
              props.device.link !== 'none' || loaded() !== null
                ? setAsks(true)
                : again()}
          >
            {text.again}
          </Button>
        }
      />
      <Outcome done={null} problem={props.problem} />
      <Show when={asks()}>
        <ConfirmDialog
          title={text.againTitle(props.device.name)}
          text={question()}
          action={text.again}
          task={{ busy: false, problem: null, done: null }}
          onConfirm={again}
          onClose={() => setAsks(false)}
        />
      </Show>
    </Show>
  );
}

/** What everybody may see of a device: when it was seen, and what it can use. */
export function DeviceFacts(props: {
  device: MyDevicePage;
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
  const back = { to: address('devices'), label: text.title };
  return (
    <DeviceOrSetup id={props.id} asker='admin' back={back}>
      <DeviceDetails id={props.id} back={back} />
    </DeviceOrSetup>
  );
}

/**
 * `again`: to set the device up again. If somebody else has done that since the page was read, Home refuses, and the page
 * shows how it is now.
 */
export function useSetUpAgain(
  asker: 'admin' | 'person',
  make: () => Promise<DeviceSetup>,
  device: { load(): Promise<void> },
) {
  const { task, begin } = useHandOut(asker);
  async function again(): Promise<void> {
    const worked = await begin(make, text.againDone);
    if (!worked && task().problem?.code === 'changed') void device.load();
  }
  return { task, again: () => void again() };
}

function DeviceDetails(
  props: { id: string; back: { to: string; label: string } },
) {
  const app = useApplication();
  const device = useResource(
    (call) => call('GET /devices/:device', { path: [props.id] }),
    { live: true, pause: followUnseen },
  );
  /** The address may have the ID from before it was set up again. */
  const path = () => [device.data()?.id ?? props.id];
  const rename = useTask();
  const { task, again } = useSetUpAgain(
    'admin',
    () => app.call('POST /devices/:device/setup', { path: path() }),
    device,
  );
  return (
    <Ready of={device}>
      {(data) => (
        <>
          <Heading title={data().name} back={props.back}>
            <Link to={address('removeDevice', data().id)} style='remove'>
              {text.remove}
            </Link>
          </Heading>
          <Unconnected
            device={data()}
            busy={task().busy}
            problem={task().problem?.message ?? null}
            onAgain={again}
          />
          <DeviceFacts device={data()} person={data().person} />
          <Panel title={text.deviceName}>
            <Form
              task={rename.state()}
              submit={text.save}
              onSubmit={(value) =>
                rename.run(async () => {
                  device.accept(
                    await app.call('PATCH /devices/:device', {
                      path: path(),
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
