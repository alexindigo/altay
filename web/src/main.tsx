import { render } from '@solidjs/web';
import { createSignal } from 'solid-js';
import { App, type ThemeOwner } from './App.tsx';
import { createApi } from './client/api.ts';
import { browserFormats } from './client/format.ts';
import { createNavigation } from './client/navigation.ts';
import { createSession } from './client/session.ts';
import { createSetup } from './client/setup.ts';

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
  // A link is asked about before the browser moves. Without this it works too, but the question comes after the move.
  addEventListener('click', (event) => {
    const link = (event.target as Element).closest?.('a[href^="#"]');
    if (!link || event.defaultPrevented || event.button !== 0) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    navigation.open(link.getAttribute('href')!);
  });
  addEventListener('beforeunload', (event) => {
    if (navigation.guarded()) event.preventDefault();
  });
  const application = {
    call: api.call,
    now: api.now,
    formats: browserFormats(),
    navigation,
    session,
    setup: createSetup(),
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
