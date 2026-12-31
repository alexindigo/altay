// How far the setup of a device is, by what Home has seen: the profile was loaded, and the device has signed in. The
// public server tells Home of a sign-in there, sometimes only minutes later. So with one, nothing here says that a device
// was never used.
import type {
  DeviceKind,
  Link,
  MyDevicePage,
  Timestamp,
} from '../../../src/admin/types.ts';

export type Progress =
  | { step: 'waiting' }
  | { step: 'loaded'; at: Timestamp }
  | {
    step: 'connected';
    at: Timestamp;
    /** Both accounts were made by the profile, so nobody has to enter anything any more. */
    byProfile: boolean;
  };

export const WAITING: Progress = { step: 'waiting' };

/**
 * `device`: what Home says now. Returns `before` itself when that is nothing new. The first sign-in stays. `isByHand`:
 * somebody has looked at the password. Home cannot tell which of the two accounts has signed in, so the second one may
 * still need it.
 */
export function progressOf(
  device: Pick<MyDevicePage, 'lastSeen' | 'profile'> | null,
  before: Progress = WAITING,
  isByHand = false,
): Progress {
  if (device === null || before.step === 'connected') return before;
  const loaded = device.profile?.loaded ?? null;
  if (device.lastSeen !== null) {
    return {
      step: 'connected',
      at: device.lastSeen,
      byProfile: loaded !== null && !isByHand,
    };
  }
  if (loaded === null) return before.step === 'waiting' ? before : WAITING;
  return before.step === 'loaded' && before.at === loaded
    ? before
    : { step: 'loaded', at: loaded };
}

/** What is to be known about a sign-in away from home that Home has not heard of. */
const lateWords = (link: Link['state']) =>
  link === 'down'
    ? ' Home does not sync with the public server now, so it hears of a sign-in there later.'
    : '';

const names: Record<DeviceKind, string> = {
  iphone: 'the iPhone',
  mac: 'the Mac',
  davx5: 'DAVx5',
  thunderbird: 'Thunderbird',
};
const settings: Partial<Record<DeviceKind, string>> = {
  iphone: 'Settings on the iPhone',
  mac: 'System Settings on the Mac',
};

export type ProgressWords = { title: string; text: string };

export function progressWords(
  progress: Progress,
  { kind, name, link, time }: {
    kind: DeviceKind;
    name: string;
    link: Link['state'];
    time(at: Timestamp): string;
  },
): ProgressWords {
  const own = names[kind];
  if (progress.step === 'connected') {
    const rest = progress.byProfile
      ? 'There is nothing more to do here.'
      : 'Choose Done when everything has arrived.';
    return {
      title: 'Connected',
      text: `${name} signed in at ${time(progress.at)}. ${rest}`,
    };
  }
  const hears = `This page shows when ${own} has signed in.${lateWords(link)}`;
  if (progress.step === 'loaded') {
    return {
      title: 'Profile loaded',
      text: `At ${time(progress.at)}. Now install it in ${
        settings[kind]
      }. ${hears}`,
    };
  }
  return { title: 'Not connected yet', text: hears };
}

/** For the page of a device that Home has never seen, after the page with its password was closed. */
export function unseenWords(
  { kind, link, profile }: Pick<MyDevicePage, 'kind' | 'link' | 'profile'>,
  time: (at: Timestamp) => string,
): ProgressWords {
  const loaded = profile?.loaded ?? null;
  const place = settings[kind];
  if (loaded !== null) {
    return {
      title: 'The profile was loaded',
      text: `At ${
        time(loaded)
      }. If it is not installed yet, do that in ${place}. This page shows when ${
        names[kind]
      } has signed in.${lateWords(link)}`,
    };
  }
  const fresh = place === undefined
    ? 'a new password'
    : 'a new password and a new profile';
  if (link === 'none') {
    return {
      title: 'Not connected yet',
      text:
        `Nothing has signed in with the password of this device. Set it up again to get ${fresh}.`,
    };
  }
  // The device can be in use away already, and then setting it up again would only throw it out.
  return {
    title: 'Home has not seen this device yet',
    text: link === 'up'
      ? `If it has just signed in away from home, that can take a few minutes to show here. If it has not, set it up again to get ${fresh}.`
      : `Home does not sync with the public server now, so the device may already be in use away from home. If it is not, set it up again to get ${fresh}.`,
  };
}
