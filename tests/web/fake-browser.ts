/**
 * The history of a browser. A move happens at once, but the page is told later, as real browsers do it, so several
 * moves can be over before it hears of the first.
 */
export function fakeBrowser(hash = '') {
  type Entry = { hash: string; state: unknown };
  const entries: Entry[] = [{ hash, state: null }];
  let at = 0;
  let untold = 0;
  let moved = () => {};
  const put = (entry: Entry) => {
    entries.splice(++at, Infinity, entry);
  };
  return {
    entries,
    at: () => at,
    location: {
      get hash() {
        return entries[at].hash;
      },
    },
    history: {
      get state() {
        return entries[at].state;
      },
      pushState: (state: unknown, _: string, url: string) =>
        put({ state, hash: url === '#' ? '' : url }),
      replaceState(state: unknown, _?: string, url = entries[at].hash) {
        entries[at] = { state, hash: url === '#' ? '' : url };
      },
    },
    listen(listener: () => void) {
      moved = listener;
    },
    /** Back or Forward. */
    go(delta: number) {
      if (!entries[at + delta]) return;
      at += delta;
      untold++;
    },
    /** An address that was typed. */
    type(next: string) {
      if (next === entries[at].hash) return;
      put({ hash: next, state: null });
      untold++;
    },
    tell() {
      for (; untold; untold--) moved();
    },
  };
}
