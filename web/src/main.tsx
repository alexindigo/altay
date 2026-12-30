import { render } from '@solidjs/web';
import { createSignal } from 'solid-js';
import { App, type ThemeOwner } from './App.tsx';
import { createApi } from './client/api.ts';
import { browserFormats } from './client/format.ts';
import { createHandedOut } from './client/handed-out.ts';
import { createLeaving, opensApp } from './client/leaving.ts';
import { createNavigation } from './client/navigation.ts';
import { createSession } from './client/session.ts';
import { createSetup } from './client/setup.ts';
import { leaving as closingSetup } from './pages/connect.tsx';

declare global {
  /** From `theme.js`, which runs before the stylesheet. */
  var altayTheme: ThemeOwner;
}

function start(root: HTMLElement): void {
  const [spoken, setSpoken] = createSignal('');
  const session = createSession(() => api.call);
  const api = createApi({
    fetch: (url, init) => fetch(url, init),
    now: Date.now,
    signedOut: session.ended,
  });
  const navigation = createNavigation({
    location,
    history,
    listen: (changed) => addEventListener('popstate', changed),
  });
  const handedOut = createHandedOut(navigation, closingSetup);
  // Whoever signs in next on this page can be somebody else.
  session.store.subscribe(({ state }) => {
    if (state !== 'signed-in') handedOut.end();
  });
  // The browser can bring back a page as it was: not with a password on it.
  addEventListener('pageshow', (event) => {
    if (event.persisted) handedOut.end();
  });
  const leaving = createLeaving({
    guarded: navigation.guarded,
    go: (address) => location.assign(address),
  });
  // A link to a place in Altay is asked about before the browser moves. Without this it works too, but the question comes
  // after the move. A link to another app does not leave the page, so nobody is asked.
  addEventListener('click', (event) => {
    const link = (event.target as Element).closest?.('a[href]');
    if (!link || event.defaultPrevented || event.button !== 0) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
      return;
    }
    const address = link.getAttribute('href')!;
    const isPlace = address.startsWith('#');
    if (!isPlace && !opensApp(address)) return;
    event.preventDefault();
    if (isPlace) navigation.open(address);
    else leaving.openApp(address);
  });
  addEventListener('beforeunload', (event) => {
    if (leaving.mustAsk()) event.preventDefault();
  });
  const application = {
    call: api.call,
    now: api.now,
    formats: browserFormats(),
    navigation,
    session,
    setup: createSetup(),
    handedOut,
    announce: (words: string) => void setSpoken(words),
  };
  render(
    () => (
      <App
        application={application}
        theme={globalThis.altayTheme}
        spoken={spoken}
      />
    ),
    root,
  );
  void session.start();
}

const root = document.getElementById('app');
if (root) start(root);
