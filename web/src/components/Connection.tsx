// Connecting an app: which one, and then what to do in it.
import { createSignal, For, onCleanup, Show } from 'solid-js';
import type { DeviceKind, DeviceSetup } from '../../../src/admin/types.ts';
import { passwordLines } from '../client/format.ts';
import { Outcome } from './Form.tsx';
import { Heading } from './Heading.tsx';
import { Icon } from './Icon.tsx';
import { Actions, Button } from './Link.tsx';
import { Panel } from './Panel.tsx';
import { deviceIcon } from './Roster.tsx';
import { Row } from './Row.tsx';

const FIVE_MINUTES = 5 * 60_000;

type Client = { label: string; profile: boolean; steps: string[] };

export const clients: Record<DeviceKind, Client> = {
  iphone: {
    label: 'iPhone',
    profile: true,
    steps: [
      'Open this page in Safari on the iPhone and download the profile.',
      'Open Settings, then Profile Downloaded. Tap Install.',
      'Check Calendar and Contacts.',
    ],
  },
  mac: {
    label: 'Mac',
    profile: true,
    steps: [
      'Download the profile on the Mac and open it.',
      'In System Settings, search for Device Management. Open the downloaded profile and install it.',
      'Check Calendar and Contacts.',
    ],
  },
  davx5: {
    label: 'DAVx5',
    profile: false,
    steps: [
      'In DAVx5, add an account. Choose Login with URL and user name.',
      'Enter the server address, username and device password shown here.',
      'Select the calendars and address books to sync.',
    ],
  },
  thunderbird: {
    label: 'Thunderbird',
    profile: false,
    steps: [
      'In Calendar, choose New Calendar, then On the Network.',
      'Enter the username and server address. Find calendars and enter the device password when asked.',
      'In Address Book, add a CardDAV address book with the same details.',
    ],
  },
};

export function ConnectionChoices(props: {
  disabled: boolean;
  busy: boolean;
  onChoose(kind: DeviceKind): void;
}) {
  return (
    <For each={Object.keys(clients) as DeviceKind[]}>
      {(kind) => (
        <Row
          icon={deviceIcon[kind]}
          title={clients[kind].label}
          note={clients[kind].profile
            ? 'Ready-made profile or manual setup'
            : 'Manual setup'}
          end={
            <Button
              label={`Set up ${clients[kind].label}`}
              disabled={props.disabled}
              busy={props.busy}
              onPress={() => props.onChoose(kind)}
            >
              Set up
            </Button>
          }
        />
      )}
    </For>
  );
}

export function Connection(props: {
  setup: DeviceSetup;
  back: { to: string; label: string };
  /** The address of the profile. */
  profile: string | null;
  onDone(): void;
}) {
  const client = () => clients[props.setup.device.kind];
  const person = () => props.setup.device.person;
  const [over, setOver] = createSignal(false);
  let timer = 0;
  onCleanup(() => clearTimeout(timer));
  /** Home keeps the profile for a few minutes after the first request. */
  function fetched(): void {
    timer ||= setTimeout(() => setOver(true), FIVE_MINUTES);
  }
  return (
    <>
      <Heading title={`Connect ${client().label}`} back={props.back} />
      <Panel
        title={props.setup.device.name}
        tool={<span class='dateline'>{person().name}</span>}
      >
        <div class='split'>
          <div>
            <h3>
              {props.profile
                ? 'Calendar and Contacts profile'
                : 'Account details'}
            </h3>
            <ol>
              <For each={client().steps}>{(step) => <li>{step}</li>}</For>
            </ol>
            <Show when={props.profile}>
              {(profile) => (
                <>
                  <Show
                    when={!over()}
                    fallback={
                      <p role='status'>
                        The profile is no longer kept. Enter the password by
                        hand.
                      </p>
                    }
                  >
                    <a
                      class='primary'
                      href={profile()}
                      // An iPhone only offers to install a profile that it opens itself.
                      download={props.setup.device.kind === 'mac'
                        ? 'altay.mobileconfig'
                        : undefined}
                      onClick={fetched}
                    >
                      <Icon name='download' />
                      Get {client().label} profile
                    </a>
                  </Show>
                  <small>
                    Download once. It contains the password. Keep it private.
                  </small>
                </>
              )}
            </Show>
          </div>
          <div>
            <h3>Device password</h3>
            <p>
              Shown only once. {props.profile
                ? 'The profile fills this in for you.'
                : 'Use this instead of your web password.'}
            </p>
            <Secret password={props.setup.password} />
            <p>
              Username: <strong>{person().username}</strong>
              <br />
              Server: <strong>{props.setup.server}</strong>
            </p>
          </div>
        </div>
      </Panel>
      <Actions>
        <Button style='primary' onPress={() => props.onDone()}>Done</Button>
        <small>
          Done closes these details. If you lose the password, remove this
          device and add it again.
        </small>
      </Actions>
    </>
  );
}

function Secret(props: { password: string }) {
  const [said, setSaid] = createSignal<string | null>(null);
  let secret!: HTMLDivElement;

  /** Browsers only allow copying on HTTPS pages. Then the text is selected for copying by hand. */
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(props.password);
      setSaid('Copied');
    } catch {
      getSelection()?.selectAllChildren(secret);
      setSaid('Selected. Copy by hand.');
    }
  }

  return (
    <>
      <div class='secret' ref={secret}>
        <For each={passwordLines(props.password)}>
          {(line, index) => (
            <>
              <Show when={index() > 0}>
                <br />
              </Show>
              {line}
            </>
          )}
        </For>
      </div>
      <Actions>
        <Button icon='copy' onPress={copy}>
          Copy password
        </Button>
        <Outcome done={said()} problem={null} />
      </Actions>
    </>
  );
}
