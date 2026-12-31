// What Home has handed out for one device: its password, and the address of its profile. They are only here, in memory,
// and only while the page of that device is open.
import type { DeviceSetup } from '../../../src/admin/types.ts';
import type { Guard, Navigation } from './navigation.ts';
import { createStore } from './state.ts';

/** `lost`: what is asked before the page is left. */
export function createHandedOut(navigation: Navigation, lost: Guard) {
  const store = createStore<DeviceSetup | null>(null);
  let endGuard = () => {};
  /** Which stay on a page this is. After `end` it is another one, also at the same address. */
  let visit = 0;
  /** The page that shows it. */
  let home = '';

  navigation.place.subscribe((place) => {
    if (place !== home) end();
  });

  /**
   * The page becomes the page of the device that `make` returns, in the place of the one that asked for it: that one is
   * done, or it is about the device before. So loading the page again shows the device. Whoever has left stays away.
   */
  async function begin(
    make: () => Promise<DeviceSetup>,
    pageOf: (device: string) => string,
  ): Promise<DeviceSetup> {
    const mine = visit;
    // From now on: the answer has the only copy of the password.
    const endBefore = endGuard;
    endGuard = navigation.protect(() => lost);
    endBefore();
    try {
      const made = await make();
      if (mine === visit) {
        home = pageOf(made.device.id);
        store.set(made);
        navigation.rename(home);
      }
      return made;
    } catch (error) {
      if (mine === visit) end();
      throw error;
    }
  }

  /** Nobody needs the password any more, so nobody is asked before the page is left. */
  function letGo(): void {
    endGuard();
    endGuard = () => {};
  }

  /** The password is gone from here. One that is still on its way is not taken any more. */
  function end(): void {
    visit++;
    home = '';
    store.set(null);
    letGo();
  }

  return { store, begin, letGo, end };
}

export type HandedOut = ReturnType<typeof createHandedOut>;
