// Where the pages are: the part of the address after `#`. Someone who has typed something is asked before it is lost,
// also with the browser's Back button.
import { createStore } from './state.ts';

export type Browser = {
  location: { hash: string };
  history: {
    readonly state: unknown;
    replaceState(state: unknown, unused: string, url?: string): void;
    go(delta: number): void;
  };
  /** Calls back after every change of the address. */
  listen(changed: () => void): void;
};

/** What would be lost, in words for the question. */
export type Guard = { title: string; text: string; leave: string };

export function createNavigation(browser: Browser) {
  const { location, history } = browser;
  const place = createStore(location.hash);
  const question = createStore<Guard | null>(null);
  let index = positionOf(history.state) ?? 0;
  let guard: (() => Guard | null) | null = null;
  let returning = false;
  let decided = false;
  let wanted: { hash: string; delta: number | null } | null = null;

  function positionOf(state: unknown): number | null {
    const at = (state as { altay?: unknown } | null)?.altay;
    return typeof at === 'number' ? at : null;
  }

  function changed(): void {
    const at = positionOf(history.state);
    const hash = location.hash;
    if (returning) {
      if (at !== index) return;
      returning = false;
      if (decided) go();
      return;
    }
    if (hash === place.get() && (at === null || at === index)) {
      // The same link again replaces the entry.
      if (at === null) history.replaceState({ altay: index }, '');
      return;
    }
    const lost = hash === place.get() ? null : guard?.() ?? null;
    if (lost) {
      // The browser has moved already: go back, then ask.
      const delta = at === null ? 1 : at - index;
      wanted = { hash, delta: at === null ? null : delta };
      returning = true;
      history.go(-delta);
      question.set(lost);
      return;
    }
    if (at === null) history.replaceState({ altay: index + 1 }, '');
    index = at ?? index + 1;
    guard = null;
    place.set(hash);
  }

  function open(hash: string): void {
    location.hash = hash;
  }

  /** Not a new step for Back: for a place that leads elsewhere. */
  function replace(hash: string): void {
    history.replaceState({ altay: index }, '', hash);
    guard = null;
    place.set(hash);
  }

  function leave(): void {
    guard = null;
    question.set(null);
    // The browser may still be on its way back.
    if (returning) decided = true;
    else go();
  }

  function go(): void {
    const target = wanted;
    wanted = null;
    decided = false;
    if (!target) return;
    if (target.delta === null) open(target.hash);
    else history.go(target.delta);
  }

  function stay(): void {
    wanted = null;
    question.set(null);
  }

  /** Asks before the present page is left, while `check` returns something. */
  function protect(check: () => Guard | null): void {
    guard = check;
  }

  history.replaceState({ altay: index }, '');
  browser.listen(changed);

  return {
    place,
    question,
    open,
    replace,
    leave,
    stay,
    protect,
    /** Whether closing the window would lose something. */
    guarded: () => (guard?.() ?? null) !== null,
    release: () => {
      guard = null;
    },
  };
}

export type Navigation = ReturnType<typeof createNavigation>;
