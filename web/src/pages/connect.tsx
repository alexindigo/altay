// A device that is being set up: just added, or set up again. Its password is gone with the page.
import type { JSX } from '@solidjs/web';
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  Show,
} from 'solid-js';
import type {
  DeviceSetup,
  MyDevicePage,
  Profile,
} from '../../../src/admin/types.ts';
import { isOnlyHere, signatureSeen, whereAmI } from '../client/handover.ts';
import {
  type Progress,
  progressOf,
  progressWords,
} from '../client/progress.ts';
import { address } from '../client/routes.ts';
import { Connection } from '../components/Connection.tsx';
import {
  FOLLOW,
  keepFocus,
  Stale,
  track,
  useApplication,
  useGo,
  useResource,
  useTask,
} from './support.tsx';

/** What is asked before a page with a password on it is left. */
export const leaving = {
  title: 'Close this setup?',
  text:
    'If the device is not connected yet, you can set it up again later, with a new password.',
  leave: 'Close setup',
};

const text = {
  renewed: 'There is a new address.',
};

/** The admin sets up the devices of everybody, and everyone else their own. */
const routes = {
  admin: {
    read: 'GET /devices/:device',
    renew: 'POST /devices/:device/profile',
    end: 'DELETE /devices/:device/profile',
  },
  person: {
    read: 'GET /my/devices/:device',
    renew: 'POST /my/devices/:device/profile',
    end: 'DELETE /my/devices/:device/profile',
  },
} as const;
export type Asker = keyof typeof routes;
const pages = { admin: 'device', person: 'myDevice' } as const;

/** Asks Home for a setup. The page of the device then shows it. */
export function useHandOut(asker: Asker) {
  const { handedOut, announce } = useApplication();
  const task = useTask();
  const begin = (
    make: () => Promise<DeviceSetup>,
    said: (name: string) => string,
  ): Promise<boolean> =>
    task.run(async () => {
      const { device } = await handedOut.begin(
        make,
        (id) => address(pages[asker], id),
      );
      announce(said(device.name));
    });
  return { task: task.state, begin };
}

/** The page of one device: its setup as long as its password is here, and otherwise what is known about it. */
export function DeviceOrSetup(props: {
  id: string;
  asker: Asker;
  back: { to: string; label: string };
  children: JSX.Element;
}) {
  const { handedOut } = useApplication();
  const go = useGo();
  const handed = track(handedOut.store);
  const setup = () => {
    const one = handed();
    return one?.device.id === props.id ? one : null;
  };
  return (
    <Show when={setup()} fallback={props.children}>
      {(made) => (
        <SetupPage
          setup={made()}
          asker={props.asker}
          back={props.back}
          onDone={() => go(props.back.to)}
        />
      )}
    </Show>
  );
}

function SetupPage(props: {
  setup: DeviceSetup;
  asker: Asker;
  back: { to: string; label: string };
  onDone(): void;
}) {
  const app = useApplication();
  const renewal = useTask();
  const path = () => [props.setup.device.id];
  const [profile, setProfile] = createSignal<Profile | null>(
    props.setup.profile,
  );
  /** What Home has seen since then. */
  const device = useResource<MyDevicePage>(
    (call) => call(routes[props.asker].read, { path: path() }),
    { live: true, pause: () => FOLLOW },
  );
  const [isByHand, setIsByHand] = createSignal(false);
  const progress = createMemo<Progress>((before) =>
    progressOf(device.data(), before, isByHand())
  );
  const words = () =>
    progressWords(progress(), {
      kind: props.setup.device.kind,
      name: props.setup.device.name,
      link: device.data()?.link ?? 'none',
      time: app.formats.time,
    });
  createEffect(progress, (now) => {
    if (now.step === 'waiting') return;
    const { title, text } = words();
    app.announce(`${title}. ${text}`);
    if (now.step === 'loaded' || !now.byProfile) return;
    app.handedOut.letGo();
    // What was only for the way there is gone from the page.
    keepFocus();
  });
  // Somebody has removed the device, or set it up again on another page: nothing here works any more.
  createEffect(
    () => {
      const known = device.data();
      return known === null
        ? device.problem()?.code === 'not_found'
        : known.id !== props.setup.device.id;
    },
    (isOver) => {
      if (isOver) app.handedOut.end();
    },
  );

  const [now, setNow] = createSignal(app.now());
  // Looking at the clock also works after the computer has slept. It never goes back by the part of a second that the
  // answers of Home leave out, or an address that has ended would come back for a moment.
  const timer = setInterval(
    () => setNow((before) => Math.max(before, app.now())),
    1000,
  );
  onCleanup(() => clearInterval(timer));

  let left = false;
  onCleanup(() => {
    left = true;
  });
  /** Has ended when no new address can come any more. */
  let renewed: Promise<unknown> = Promise.resolve();

  async function renew(): Promise<void> {
    const work = renewal.run(async () => {
      const next = await app.call(routes[props.asker].renew, {
        path: path(),
        body: { password: props.setup.password },
      });
      if (left) return;
      setNow(app.now());
      setProfile(next);
      // An answer that is on its way is about the address before.
      device.expire();
      const known = device.data();
      const { until } = next;
      if (known) device.accept({ ...known, profile: { loaded: null, until } });
      void device.load();
    });
    renewed = Promise.all([renewed, work]);
    if (!await work || left) return;
    app.announce(text.renewed);
    keepFocus();
  }

  function done(): void {
    if (profile()) {
      const { end } = routes[props.asker];
      const device = path();
      // Home must hear of the end after the address that is still on its way, or that one would stay.
      renewed.then(() => app.call(end, { path: device })).catch(() => {
        // Home forgets it by itself soon.
      });
    }
    props.onDone();
  }

  const offer = () => {
    const one = profile();
    if (one === null) return null;
    const state = device.data()?.profile ?? { loaded: null, until: one.until };
    return {
      address: isOnlyHere(location.hostname)
        ? null
        : new URL(one.path, location.origin).href,
      path: one.path,
      until: app.formats.time(state.until),
      ended: state.until <= now(),
      loaded: state.loaded !== null,
      signature: signatureSeen(one, now()),
      renewal: renewal.state(),
      onRenew: () => void renew(),
    };
  };

  return (
    <>
      <Stale of={device} />
      <Connection
        setup={props.setup}
        back={props.back}
        here={whereAmI(navigator)}
        profile={offer()}
        progress={{ ...progress(), ...words() }}
        onByHand={() => setIsByHand(true)}
        onDone={done}
      />
    </>
  );
}
