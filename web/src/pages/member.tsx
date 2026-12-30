// The pages of a member. Everything here is their own.
import { Show } from 'solid-js';
import type { AccessRow, MyDevice } from '../../../src/admin/types.ts';
import { address } from '../client/routes.ts';
import { Heading, Section } from '../components/Heading.tsx';
import { Notice } from '../components/Notice.tsx';
import { Roster } from '../components/Roster.tsx';
import { AccessRows } from '../components/Sharing.tsx';
import { DeviceOrSetup } from './connect.tsx';
import {
  DeviceFacts,
  seenWords,
  Unconnected,
  useSetUpAgain,
} from './devices.tsx';
import {
  followUnseen,
  Ready,
  useApplication,
  useResource,
} from './support.tsx';

const text = {
  devices: 'My devices',
  connected: 'Connected devices',
  seenAtHome: 'Last seen at home',
  noDevices: 'No devices yet. Ask the person who runs Altay to add one.',
  calendars: 'My calendars',
  list: 'Calendars',
  noCalendars: 'There is no calendar yet.',
  usual: 'Use your usual app',
  usualText:
    'Open your calendar app to see events. Ask the person who runs Altay if you need to change a shared calendar.',
};

export function MemberDevices(props: {
  devices: MyDevice[];
  to(id: string): string;
}) {
  const app = useApplication();
  return (
    <Section
      title={text.connected}
      tool={props.devices.length ? <small>{text.seenAtHome}</small> : undefined}
    >
      <Show when={props.devices.length} fallback={<p>{text.noDevices}</p>}>
        <Roster
          devices={props.devices.map(({ id, name, kind, lastSeen }) => ({
            id,
            name,
            kind,
            to: props.to(id),
            seen: seenWords(lastSeen, app),
          }))}
        />
      </Show>
    </Section>
  );
}

export function MemberCalendars(props: { rows: AccessRow[] }) {
  return (
    <>
      <Section title={text.list}>
        <Show when={props.rows.length} fallback={<p>{text.noCalendars}</p>}>
          <AccessRows rows={props.rows} />
        </Show>
      </Section>
      <Notice title={text.usual} text={text.usualText} />
    </>
  );
}

export function MyDevices() {
  const devices = useResource((call) => call('GET /my/devices'));
  return (
    <Ready of={devices}>
      {(data) => (
        <>
          <Heading title={text.devices} />
          <MemberDevices
            devices={data()}
            to={(id) => address('myDevice', id)}
          />
        </>
      )}
    </Ready>
  );
}

export function MyDevicePage(props: { id: string }) {
  const back = { to: address('myDevices'), label: text.devices };
  return (
    <DeviceOrSetup id={props.id} asker='person' back={back}>
      <MyDeviceDetails id={props.id} back={back} />
    </DeviceOrSetup>
  );
}

function MyDeviceDetails(
  props: { id: string; back: { to: string; label: string } },
) {
  const app = useApplication();
  const device = useResource(
    (call) => call('GET /my/devices/:device', { path: [props.id] }),
    { live: true, pause: followUnseen },
  );
  const { task, again } = useSetUpAgain(
    'person',
    () =>
      app.call('POST /my/devices/:device/setup', {
        path: [device.data()?.id ?? props.id],
      }),
    device,
  );
  return (
    <Ready of={device}>
      {(data) => (
        <>
          <Heading title={data().name} back={props.back} />
          <Unconnected
            device={data()}
            busy={task().busy}
            problem={task().problem?.message ?? null}
            onAgain={again}
          />
          <DeviceFacts device={data()} />
        </>
      )}
    </Ready>
  );
}

export function MyCalendars() {
  const rows = useResource((call) => call('GET /my/collections'));
  return (
    <Ready of={rows}>
      {(data) => (
        <>
          <Heading title={text.calendars} />
          <MemberCalendars rows={data()} />
        </>
      )}
    </Ready>
  );
}
