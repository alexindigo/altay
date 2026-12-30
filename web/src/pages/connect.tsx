// A device that is being set up: just added, or set up again. Its password is gone with the page.
import type { JSX } from '@solidjs/web';
import { createSignal, onCleanup, Show } from 'solid-js';
import type { DeviceSetup, Profile } from '../../../src/admin/types.ts';
import { isOnlyHere, whereAmI } from '../client/handover.ts';
import { address } from '../client/routes.ts';
import { Connection } from '../components/Connection.tsx';
import {
  keepFocus,
  track,
  useApplication,
  useGo,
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

const AFTER_LOADING = 5 * 60_000;

/** The admin sets up the devices of everybody, and everyone else their own. */
const routes = {
  admin: {
    renew: 'POST /devices/:device/profile',
    end: 'DELETE /devices/:device/profile',
  },
  person: {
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
  const [now, setNow] = createSignal(app.now());
  // Looking at the clock also works after the computer has slept.
  const timer = setInterval(() => setNow(app.now()), 1000);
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
    });
    renewed = Promise.all([renewed, work]);
    if (!await work || left) return;
    app.announce(text.renewed);
    keepFocus();
  }

  /** Home ends it some minutes after the first request, and only this machine knows of its own. */
  function taken(): void {
    setProfile((one) =>
      one && { ...one, until: Math.min(one.until, app.now() + AFTER_LOADING) }
    );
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
    return one && {
      address: isOnlyHere(location.hostname)
        ? null
        : new URL(one.path, location.origin).href,
      path: one.path,
      until: app.formats.time(one.until),
      ended: one.until <= now(),
      signed: one.signed,
      renewal: renewal.state(),
      onRenew: () => void renew(),
      onTaken: taken,
    };
  };

  return (
    <Connection
      setup={props.setup}
      back={props.back}
      here={whereAmI(navigator)}
      profile={offer()}
      onDone={done}
    />
  );
}
