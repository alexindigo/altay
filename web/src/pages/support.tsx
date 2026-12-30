// What every page uses: the application around it, what it has read, and what it does.
import type { JSX } from '@solidjs/web';
import {
  createContext,
  createSignal,
  onCleanup,
  Show,
  useContext,
} from 'solid-js';
import type { Call, Problem } from '../client/api.ts';
import type { Formats } from '../client/format.ts';
import type { HandedOut } from '../client/handed-out.ts';
import type { Navigation } from '../client/navigation.ts';
import { createResource } from '../client/resource.ts';
import { address } from '../client/routes.ts';
import type { createSession } from '../client/session.ts';
import type { createSetup } from '../client/setup.ts';
import type { Store } from '../client/state.ts';
import { createTask } from '../client/task.ts';
import { Heading } from '../components/Heading.tsx';
import { Button, Link } from '../components/Link.tsx';
import { Empty, Notice } from '../components/Notice.tsx';

export type Application = {
  call: Call;
  /** Home's clock. */
  now(): number;
  formats: Formats;
  navigation: Navigation;
  session: ReturnType<typeof createSession>;
  setup: ReturnType<typeof createSetup>;
  handedOut: HandedOut;
  /** For a screen reader, about something that has happened on another page or without a visible word. */
  announce(words: string): void;
};

export const ApplicationContext = createContext<Application>();
export const useApplication = () => useContext(ApplicationContext);

/** The value of a plain store, for views. */
export function track<T>(store: Store<T>): () => T {
  const [value, setValue] = createSignal<{ of: T }>({ of: store.get() }, {
    ownedWrite: true,
  });
  onCleanup(store.subscribe((next) => setValue({ of: next })));
  return () => value().of;
}

const REFRESH = 30_000;

/** Reads at once, and again every half minute when `live`, but not while nobody looks. */
export function useResource<T>(
  read: (call: Call) => Promise<T>,
  options: { live?: boolean } = {},
) {
  const { call } = useApplication();
  const resource = createResource(() => read(call));
  const state = track(resource.store);
  void resource.load();
  if (options.live) {
    const refresh = () => {
      if (document.visibilityState === 'visible') void resource.load();
    };
    const timer = setInterval(refresh, REFRESH);
    document.addEventListener('visibilitychange', refresh);
    onCleanup(() => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    });
  }
  return {
    data: () => state().data,
    problem: () => state().problem,
    load: resource.load,
    accept: resource.accept,
  };
}

export type PageResource<T> = ReturnType<typeof useResource<T>>;

export function useTask(problem: Problem | null = null) {
  const task = createTask(problem);
  return { state: track(task.store), run: task.run, clear: task.clear };
}

const text = {
  gone: 'Not found',
  goneText: 'It may have been removed. Go back to the list and try again.',
  goneBack: 'Go to the start page',
  failed: 'This page could not be loaded',
  stale: 'This page may be out of date',
  again: 'Try again',
};

/**
 * To another page when something is finished. Not when the person has left meanwhile: then they stay where they are.
 */
export function useGo(): (hash: string) => void {
  const { navigation } = useApplication();
  let here = true;
  onCleanup(() => {
    here = false;
  });
  return (hash) => {
    if (!here) return;
    navigation.release();
    navigation.open(hash);
  };
}

/** Reads something again. */
export function Retry(props: { of: { load(): Promise<void> } }) {
  return <Button onPress={() => void props.of.load()}>{text.again}</Button>;
}

/** The page once its data is there, or why it is not. */
export function Ready<T>(props: {
  of: PageResource<T>;
  children: (data: () => T) => JSX.Element;
}) {
  const again = () => <Retry of={props.of} />;
  return (
    <Show
      when={props.of.data() as NonNullable<T> | null}
      fallback={
        <Show
          when={props.of.problem()}
          fallback={<div class='loading' aria-busy='true' />}
        >
          {(problem) => (
            <Show
              when={problem().code === 'not_found'}
              fallback={
                <>
                  <Heading title={text.failed} />
                  <Notice
                    tone='warn'
                    title={problem().message}
                    action={again()}
                  />
                </>
              }
            >
              <Heading title={text.gone} />
              <Empty icon='info' title={text.gone} text={text.goneText}>
                <Link to={address('home')} style='secondary'>
                  {text.goneBack}
                </Link>
              </Empty>
            </Show>
          )}
        </Show>
      }
    >
      {(data) => (
        <>
          <Show when={props.of.problem()}>
            {(problem) => (
              <Notice
                tone='warn'
                title={text.stale}
                text={problem().message}
                action={again()}
              />
            )}
          </Show>
          {props.children(data as () => T)}
        </>
      )}
    </Show>
  );
}

/** When the button that had the focus is gone, the page's heading gets it, not nothing. */
export function keepFocus(): void {
  setTimeout(() => {
    if (document.activeElement && document.activeElement !== document.body) {
      return;
    }
    document.querySelector<HTMLElement>('h1')?.focus();
  });
}

/** The signed-in person. */
export function useMyId(): () => string | null {
  const session = track(useApplication().session.store);
  return () => {
    const now = session();
    return now.state === 'signed-in' ? now.person.id : null;
  };
}
