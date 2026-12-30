// Where the pages are: the part of the address after `#`. Someone who has typed something is asked before it is lost,
// also with the browser's Back button.
//
// A link is asked about before the browser moves. Back, Forward and an address that is typed move the browser first;
// then the page stays as it is and the question is about wherever the browser is now, however it got there. Only the
// answer brings the two together again: "leave" takes the page to the browser, "stay" takes the address back to the
// page. Both happen at once. Nothing here waits for a move of the browser or counts how many entries it went past.
import { createStore } from './state.ts';

export type Browser = {
  location: { readonly hash: string };
  history: {
    readonly state: unknown;
    pushState(state: unknown, unused: string, url: string): void;
    replaceState(state: unknown, unused: string, url?: string): void;
  };
  /** Calls back after the browser has moved by itself. */
  listen(moved: () => void): void;
};

/** What would be lost, in words for the question. */
export type Guard = { title: string; text: string; leave: string };

export function createNavigation(browser: Browser) {
  const { location, history } = browser;
  const place = createStore(location.hash);
  const question = createStore<Guard | null>(null);
  /** The order of the entry that the page belongs to. Only for telling Back from Forward. */
  let order = orderOf(history.state) ?? 0;
  /** One for each part of the page that has something to lose. The latest is asked about first. */
  const guards = new Set<{ check: () => Guard | null }>();
  /** What to do after "leave". `null`: go where the browser is. */
  let wanted: (() => void) | null = null;

  /** `null` for an entry that the browser has made, from an address that was typed. */
  function orderOf(state: unknown): number | null {
    const at = (state as { altay?: unknown } | null)?.altay;
    return typeof at === 'number' ? at : null;
  }

  function wouldLose(): Guard | null {
    for (const { check } of [...guards].reverse()) {
      const lost = check();
      if (lost) return lost;
    }
    return null;
  }

  function arrive(at: number): void {
    order = at;
    guards.clear();
    wanted = null;
    question.set(null);
    place.set(location.hash);
  }

  /** The page goes to where the browser is. */
  function follow(): void {
    const at = orderOf(history.state) ?? order + 1;
    history.replaceState({ altay: at }, '');
    arrive(at);
  }

  /** The address goes back to the page: a new entry after an earlier one, or in the place of a later one. */
  function restore(): void {
    if (location.hash === place.get()) return;
    const at = orderOf(history.state);
    if (at !== null && at < order) {
      order = at + 1;
      history.pushState({ altay: order }, '', place.get() || '#');
    } else {
      order = Math.max(at ?? 0, order + 1);
      history.replaceState({ altay: order }, '', place.get() || '#');
    }
  }

  function moved(): void {
    wanted = null;
    if (location.hash === place.get()) {
      // Here already, or here again.
      order = orderOf(history.state) ?? order;
      history.replaceState({ altay: order }, '');
      question.set(null);
      return;
    }
    const lost = wouldLose();
    if (lost) question.set(lost);
    else follow();
  }

  /** Does something that ends the page, after asking when that would lose something. */
  function ask(action: () => void): void {
    const lost = wouldLose();
    if (!lost) return action();
    restore();
    wanted = action;
    question.set(lost);
  }

  function push(hash: string): void {
    if (hash === location.hash && hash === place.get()) return;
    const at = (orderOf(history.state) ?? order) + 1;
    history.pushState({ altay: at }, '', hash);
    arrive(at);
  }

  /** Not a new step for Back: for a place that leads elsewhere. */
  function replace(hash: string): void {
    history.replaceState({ altay: order }, '', hash);
    arrive(order);
  }

  /**
   * The page has another address from now on. It is no step for Back, and nothing on the page is lost by it: an open
   * question stays open, also when the browser has moved already.
   */
  function rename(hash: string): void {
    if (location.hash === place.get()) {
      history.replaceState({ altay: order }, '', hash);
    }
    place.set(hash);
  }

  function leave(): void {
    if (question.get() === null) return;
    const action = wanted ?? follow;
    wanted = null;
    question.set(null);
    action();
  }

  function stay(): void {
    wanted = null;
    question.set(null);
    restore();
  }

  /**
   * Asks before the present page is left, while `check` returns something. Returns how to end this, and only this: other
   * parts of the page can still have something to lose.
   */
  function protect(check: () => Guard | null): () => void {
    const guard = { check };
    guards.add(guard);
    return () => {
      if (guards.delete(guard)) askLess();
    };
  }

  /** Nothing on the whole page can be lost any more. */
  function release(): void {
    guards.clear();
    askLess();
  }

  /** An open question is about what is left, or there is nothing to ask any more. */
  function askLess(): void {
    if (question.get() === null) return;
    const lost = wouldLose();
    question.set(lost);
    if (lost) return;
    wanted = null;
    if (location.hash !== place.get()) follow();
  }

  history.replaceState({ altay: order }, '');
  browser.listen(moved);

  return {
    place,
    question,
    ask,
    open: (hash: string) => ask(() => push(hash)),
    replace,
    rename,
    leave,
    stay,
    protect,
    release,
    /** Whether closing the window would lose something. */
    guarded: () => wouldLose() !== null,
  };
}

export type Navigation = ReturnType<typeof createNavigation>;
