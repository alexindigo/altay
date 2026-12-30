// A device that is being set up: just added, or set up again. The password exists only here, in memory, and is gone with
// the page.
import { createSignal, onCleanup } from 'solid-js';
import type { DeviceSetup, Profile } from '../../../src/admin/types.ts';
import { isOnlyHere, whereAmI } from '../client/handover.ts';
import { Connection } from '../components/Connection.tsx';
import { keepFocus, useApplication, useTask } from './support.tsx';

const text = {
  leave: {
    title: 'Close this setup?',
    text:
      'If the device is not connected yet, you can set it up again later, with a new password.',
    leave: 'Close setup',
  },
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

/**
 * Holds what Home has handed out, and asks before it is lost. `onReturn`: the browser has brought the page back, and the
 * password is gone from it.
 */
export function useSetup(onReturn = () => {}) {
  const app = useApplication();
  const task = useTask();
  const [setup, setSetup] = createSignal<DeviceSetup | null>(null);
  let left = false;
  let endGuard = () => {};

  async function begin(
    make: () => Promise<DeviceSetup>,
    said: (name: string) => string,
  ): Promise<void> {
    // From now on: the answer has the only copy of the password.
    const endBefore = endGuard;
    endGuard = app.navigation.protect(() => text.leave);
    endBefore();
    const worked = await task.run(async () => {
      const made = await make();
      if (!left) setSetup(made);
      app.announce(said(made.device.name));
    });
    if (!worked) endGuard();
  }

  /** The browser can bring back a page as it was: not with a password on it. */
  function returned(event: PageTransitionEvent): void {
    if (!event.persisted || setup() === null) return;
    setSetup(null);
    endGuard();
    onReturn();
  }
  addEventListener('pageshow', returned);
  onCleanup(() => {
    left = true;
    endGuard();
    removeEventListener('pageshow', returned);
  });
  return { setup, task: task.state, begin };
}

export function SetupPage(props: {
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
