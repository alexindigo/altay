// Connecting an app: which one, and then what to do in it.
import type { JSX } from '@solidjs/web';
import { createSignal, For, Show } from 'solid-js';
import type { DeviceKind, DeviceSetup } from '../../../src/admin/types.ts';
import { passwordLines } from '../client/format.ts';
import {
  davx5Address,
  type Here,
  type SignatureSeen,
} from '../client/handover.ts';
import type { Progress, ProgressWords } from '../client/progress.ts';
import type { TaskState } from '../client/task.ts';
import { Outcome } from './Form.tsx';
import { Heading } from './Heading.tsx';
import { Icon } from './Icon.tsx';
import { Actions, Button, Outside } from './Link.tsx';
import { Notice } from './Notice.tsx';
import { Disclosure, Panel } from './Panel.tsx';
import { QrCode } from './QrCode.tsx';
import { deviceIcon } from './Roster.tsx';
import { Row } from './Row.tsx';

type Client = {
  label: string;
  profile: boolean;
  /** Where the steps begin that are the same on every way. */
  steps: string[];
};

const CHOOSE = 'Select the calendars and address books to sync.';
const INSTALL =
  'Tap Install at the top, and enter the passcode if iOS asks for it.';
const AGAIN = 'Install again until it says Profile Installed.';
/** By what iOS says about the signature. It only may say something where the iPhone can know more than Home. */
const install: Record<SignatureSeen, string> = {
  verified: `${INSTALL} Tap ${AGAIN}`,
  'not-verified':
    `${INSTALL} iOS may mention that the profile is not verified: just tap ${AGAIN}`,
  'not-signed':
    `${INSTALL} iOS mentions that the profile is not signed: just tap ${AGAIN}`,
};

export const clients: Record<DeviceKind, Client> = {
  iphone: {
    label: 'iPhone',
    profile: true,
    steps: [
      'Safari asks about a configuration profile. Tap Allow, then Close.',
      'Open Settings and tap Profile Downloaded.',
      install.verified,
      'Open Calendar and Contacts. Your calendars and contacts appear there.',
    ],
  },
  mac: {
    label: 'Mac',
    profile: true,
    steps: [
      'Open the file that was downloaded.',
      'In System Settings, search for Device Management. Open the profile there and install it.',
      'Open Calendar and Contacts. Your calendars and contacts appear there.',
    ],
  },
  davx5: {
    label: 'DAVx5',
    profile: false,
    steps: [
      'In DAVx5, add an account. Choose Login with URL and user name.',
      'Enter the server address, username and device password shown here.',
      CHOOSE,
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

/** What iOS asks on the way, in its order. */
export function iphoneSteps(signature: SignatureSeen): string[] {
  return clients.iphone.steps.map((step) =>
    step === install.verified ? install[signature] : step
  );
}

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

/** The way of the profile to the phone or the Mac. */
export type ProfileOffer = {
  /** The whole address. `null` when no other machine can open it. */
  address: string | null;
  /** The same, for a button on this machine. */
  path: string;
  /** Such as `10:57 AM`. */
  until: string;
  ended: boolean;
  signature: SignatureSeen;
  /** Home has seen that something has asked for it. */
  loaded: boolean;
  renewal: TaskState;
  onRenew(): void;
};

export function Connection(props: {
  setup: DeviceSetup;
  back: { to: string; label: string };
  here: Here;
  profile: ProfileOffer | null;
  /** How far it is, in words too. */
  progress: Progress & ProgressWords;
  /** The password for typing was looked at. */
  onByHand(): void;
  onDone(): void;
}) {
  const kind = () => props.setup.device.kind;
  const client = () => clients[kind()];
  const person = () => props.setup.device.person;
  const isConnected = () => props.progress.step === 'connected';
  /** The profile has made both accounts. Whoever does it by hand may still need the password for the second one. */
  const isFinished = () =>
    props.progress.step === 'connected' && props.progress.byProfile;
  /** Then somebody needs the button first, and looks at something else while the rest happens. */
  const isItself = () =>
    kind() === 'iphone' && props.here === 'iphone' ||
    kind() === 'davx5' && props.here === 'android';
  /** How far it is, and the way out. */
  const box = () => (
    <Notice
      tone={isConnected() ? 'ok' : 'info'}
      title={props.progress.title}
      text={props.progress.text}
      action={
        <Button
          style={isConnected() ? 'primary' : 'secondary'}
          onPress={() => props.onDone()}
        >
          Done
        </Button>
      }
    />
  );
  return (
    <>
      <Heading title={`Connect ${client().label}`} back={props.back} />
      <Show when={!isItself()}>{box()}</Show>
      <Show when={!isFinished()}>
        <Panel
          title={props.setup.device.name}
          tool={<span class='dateline'>{person().name}</span>}
        >
          <Show
            when={props.profile}
            fallback={<ByHand setup={props.setup} here={props.here} />}
          >
            {(profile) => (
              <Show
                when={kind() === 'mac'}
                fallback={
                  <Show
                    when={props.here === 'iphone'}
                    fallback={
                      <ToIphone profile={profile()} setup={props.setup} />
                    }
                  >
                    <OnIphone profile={profile()} />
                  </Show>
                }
              >
                <ToMac profile={profile()} setup={props.setup} />
              </Show>
            )}
          </Show>
        </Panel>
        <Show when={props.profile}>
          <Disclosure
            title='Set it up by hand instead'
            onOpen={props.onByHand}
          >
            <div class='stack'>
              <p>
                Add a CalDAV account for calendars and a CardDAV account for
                contacts, both with these details.
              </p>
              <Login setup={props.setup} />
            </div>
          </Disclosure>
        </Show>
      </Show>
      <Show when={isItself()}>{box()}</Show>
      <Show when={!isFinished()}>
        <small>
          The password is not shown again. If the device does not connect, open
          it later and choose Set up again.
        </small>
      </Show>
    </>
  );
}

// An iPhone, seen from another machine

function ToIphone(props: { profile: ProfileOffer; setup: DeviceSetup }) {
  return (
    <Show
      when={props.profile.address}
      fallback={<NotFromHere what='The iPhone' server={props.setup.server} />}
    >
      {(address) => (
        <div class='split'>
          <div>
            <h3>On the iPhone</h3>
            <Steps
              first={[
                'Connect it to the Wi-Fi at home.',
                'Open Camera and point it at the code. Tap the link that appears.',
              ]}
              then={iphoneSteps(props.profile.signature)}
            />
            <Disclosure title='If it does not work'>
              <ul>
                <li>
                  The address does not open, or the page is empty: the iPhone is
                  not in your home network. Check the Wi-Fi, and switch off a
                  VPN.
                </li>
                <li>
                  Another browser opened: type the address in Safari.
                </li>
                <li>
                  Settings does not show the profile: iOS keeps it for 8 minutes
                  only, so scan the code again.
                </li>
              </ul>
            </Disclosure>
          </div>
          <div class='handover'>
            <Lasting profile={props.profile} what='This address works'>
              <QrCode
                text={address()}
                label='QR code with the address of the profile. The same address follows as text.'
              />
              <Address text={address()}>
                Without a camera, type this address in Safari:
              </Address>
            </Lasting>
          </div>
        </div>
      )}
    </Show>
  );
}

// An iPhone, seen on itself

function OnIphone(props: { profile: ProfileOffer }) {
  return (
    <>
      <div class='handover'>
        <Lasting profile={props.profile} what='The button works'>
          <GetProfile profile={props.profile} label='iPhone' />
          <Steps
            first={['Tap Get iPhone profile.']}
            then={iphoneSteps(props.profile.signature)}
          />
        </Lasting>
      </div>
      <Show when={!props.profile.ended && props.profile.address}>
        {(address) => (
          <Disclosure title='For another iPhone'>
            <div class='stack'>
              <Address text={address()}>
                Do not use the button. In the Wi-Fi at home, type this address
                in Safari on the other iPhone:
              </Address>
            </div>
          </Disclosure>
        )}
      </Show>
    </>
  );
}

// A Mac, this one or another one

function ToMac(props: { profile: ProfileOffer; setup: DeviceSetup }) {
  return (
    <div class='split'>
      <div>
        <h3>On the Mac</h3>
        <Steps
          first={['Get the profile, with the button or the address.']}
          then={clients.mac.steps}
        />
      </div>
      <div class='handover'>
        <Lasting
          profile={props.profile}
          what={props.profile.address
            ? 'The button and the address work'
            : 'The button works'}
        >
          <p>If this is the Mac:</p>
          <GetProfile profile={props.profile} label='Mac' />
          <Show
            when={props.profile.address}
            fallback={
              <NotFromHere what='Another Mac' server={props.setup.server} />
            }
          >
            {(address) => (
              <Address text={address()}>
                On another Mac in your home network, open this address:
              </Address>
            )}
          </Show>
        </Lasting>
      </div>
    </div>
  );
}

// Parts of these

/** `children`: first steps with more than words in them. */
function Steps(
  props: { first?: string[]; then: string[]; children?: JSX.Element },
) {
  return (
    <ol>
      {props.children}
      <For each={[...props.first ?? [], ...props.then]}>
        {(step) => <li>{step}</li>}
      </For>
    </ol>
  );
}

function GetProfile(props: { profile: ProfileOffer; label: string }) {
  return (
    <a
      class='primary'
      href={props.profile.path}
      // An iPhone only offers to install a profile that it opens itself.
      download={props.label === 'Mac' ? 'altay.mobileconfig' : undefined}
    >
      <Icon name='download' />
      Get {props.label} profile
    </a>
  );
}

/** Such as `http://altay.home/p/bdkm-rtwx-hjqs`. Whoever types it reads one part after the other. */
function Address(props: { text: string; children: JSX.Element }) {
  // A new address takes the place of this one.
  const url = () => new URL(props.text);
  return (
    <div>
      <p>{props.children}</p>
      <strong class='address'>
        <span>{url().origin}</span>
        <span>{url().pathname}</span>
      </strong>
    </div>
  );
}

/** What is only good for minutes, how long that is, and a new one when it is over. */
function Lasting(props: {
  profile: ProfileOffer;
  what: string;
  children: JSX.Element;
}) {
  const renew = (style: 'primary' | 'secondary') => (
    <Actions>
      <Button
        icon='retry'
        style={style}
        busy={props.profile.renewal.busy}
        onPress={() => props.profile.onRenew()}
      >
        New address
      </Button>
      <Outcome
        done={null}
        problem={props.profile.renewal.problem?.message ?? null}
      />
    </Actions>
  );
  return (
    <Show
      when={!props.profile.ended}
      fallback={
        <>
          <p role='status'>
            <strong>The time is over.</strong> {props.profile.loaded
              ? 'The profile was loaded. If you need it once more, choose New address.'
              : 'Choose New address to go on.'}
          </p>
          {renew(props.profile.loaded ? 'secondary' : 'primary')}
        </>
      }
    >
      {props.children}
      <small>
        {props.what} until {props.profile.until}
        {props.profile.loaded
          ? '.'
          : ', or until 5 minutes after the profile was loaded.'}
      </small>
      {renew('secondary')}
    </Show>
  );
}

function NotFromHere(props: { what: string; server: string }) {
  return (
    <Notice
      tone='warn'
      title={`${props.what} cannot get the profile from here`}
      text={
        <>
          You have opened Altay with an address that works only on this
          computer. Open <strong>{props.server}</strong>{' '}
          instead, find this device there and choose Set up again. Or set it up
          by hand.
        </>
      }
    />
  );
}

// Every other app

function ByHand(props: { setup: DeviceSetup; here: Here }) {
  const kind = () => props.setup.device.kind;
  const filled = () =>
    davx5Address({
      server: props.setup.server,
      username: props.setup.device.person.username,
      password: props.setup.password,
    });
  return (
    <div class='split'>
      <div>
        <Show
          when={kind() === 'davx5'}
          fallback={
            <>
              <h3>Account details</h3>
              <Steps then={clients[kind()].steps} />
            </>
          }
        >
          <h3>On the phone</h3>
          <Show
            when={props.here === 'android'}
            fallback={
              <>
                <Steps then={clients.davx5.steps}>
                  <GetDavx5 />
                </Steps>
                <Disclosure title='Fill it in with a QR code'>
                  <div class='handover'>
                    <p>
                      After step 1, this opens DAVx5 with everything filled in.
                      It needs a scanner app that can open links of other apps,
                      such as Binary Eye. Many camera apps cannot.
                    </p>
                    <QrCode
                      text={filled()}
                      label='QR code with the server, the username and the password, for DAVx5. The same details are on this page as text.'
                    />
                  </div>
                </Disclosure>
              </>
            }
          >
            <Steps then={[CHOOSE]}>
              <GetDavx5 />
              <OpenDavx5 address={filled()} />
            </Steps>
            <Disclosure title='Set it up by hand instead'>
              <Steps then={clients.davx5.steps} />
            </Disclosure>
          </Show>
        </Show>
      </div>
      <Login setup={props.setup} />
    </div>
  );
}

/** Before anything else: DAVx5 that was never started cannot reach Altay, and says that the address is wrong. */
function GetDavx5() {
  return (
    <li>
      Install DAVx5 from{' '}
      <Outside to='https://f-droid.org/packages/at.bitfire.davdroid/'>
        F-Droid
      </Outside>{' '}
      or{' '}
      <Outside to='https://play.google.com/store/apps/details?id=at.bitfire.davdroid'>
        Google Play
      </Outside>. Start it once and allow what it asks for, on Android 17 also
      the local network.
    </li>
  );
}

function OpenDavx5(props: { address: string }) {
  return (
    <li>
      Then tap this button. It fills everything in.
      <Actions>
        <a class='primary' href={props.address}>Open DAVx5</a>
        <small>Nothing happens? DAVx5 is not installed yet.</small>
      </Actions>
    </li>
  );
}

function Login(props: { setup: DeviceSetup }) {
  return (
    <div class='stack'>
      <h3>Device password</h3>
      <p>Use this instead of your web password.</p>
      <Secret password={props.setup.password} />
      <p>
        Username: <strong>{props.setup.device.person.username}</strong>
        <br />
        Server: <strong>{props.setup.server}</strong>
      </p>
    </div>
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
