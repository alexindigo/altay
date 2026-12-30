// Which page is shown, and what is around it.
import { createEffect, createMemo, Match, Show, Switch } from 'solid-js';
import {
  address,
  allowedRoute,
  type PageName,
  parseRoute,
  type Route,
} from './client/routes.ts';
import type { Session } from './client/session.ts';
import type { SetupStep } from './client/setup.ts';
import { currentTabs } from './client/tabs.ts';
import { ConfirmDialog } from './components/Confirmation.tsx';
import { Unsaved } from './components/Form.tsx';
import { Header, type Theme, ThemeChoice } from './components/Header.tsx';
import { Heading, PageOpened } from './components/Heading.tsx';
import { Button, Link } from './components/Link.tsx';
import { Empty, Notice } from './components/Notice.tsx';
import {
  Calendars,
  CollectionPage,
  CreateCollection,
  RemoveCollection,
} from './pages/calendars.tsx';
import {
  ConflictPage,
  Conflicts,
  History,
  RefusedPage,
  Unreadable,
} from './pages/conflicts.tsx';
import {
  AddDevice,
  DevicePage,
  Devices,
  RemoveDevice,
} from './pages/devices.tsx';
import { Setup, SignIn, Unavailable } from './pages/entry.tsx';
import { MyCalendars, MyDevicePage, MyDevices } from './pages/member.tsx';
import { OverviewPage } from './pages/overview.tsx';
import {
  AddPerson,
  People,
  PersonPage,
  RemovePersonPage,
  ViewPerson,
} from './pages/people.tsx';
import { RecoveryPage, Repair } from './pages/recovery.tsx';
import { Pair, ServerAddress, ServerPage, Unpair } from './pages/server.tsx';
import {
  About,
  Backup,
  Browsers,
  ConflictSettings,
  Password,
  PublicName,
  Settings,
} from './pages/settings.tsx';
import {
  type Application,
  ApplicationContext,
  track,
  useTask,
} from './pages/support.tsx';

const text = {
  server: 'Public server',
  settings: 'Settings',
  review: 'Restore review',
  password: 'Change password',
  signOut: 'Sign out',
  stillIn: 'You are still signed in',
  missing: 'Page not found',
  missingText: 'The address is not complete, or the page has moved.',
  start: 'Go to the start page',
  unsaved: {
    title: 'Discard your changes?',
    text: 'What you typed on this page has not been saved.',
    leave: 'Discard',
  },
  stay: 'Stay here',
};

function Page(props: { route: Route }) {
  const { page, id } = props.route;
  switch (page) {
    case 'home':
      return <OverviewPage />;
    case 'devices':
      return <Devices />;
    case 'addDevice':
    case 'addDeviceFor':
      return <AddDevice person={id} />;
    case 'device':
      return <DevicePage id={id} />;
    case 'removeDevice':
      return <RemoveDevice id={id} />;
    case 'calendars':
      return <Calendars />;
    case 'createCalendar':
      return <CreateCollection book={false} />;
    case 'createBook':
      return <CreateCollection book />;
    case 'calendar':
      return <CollectionPage id={id} />;
    case 'removeCalendar':
      return <RemoveCollection id={id} />;
    case 'people':
      return <People />;
    case 'addPerson':
      return <AddPerson />;
    case 'person':
      return <PersonPage id={id} />;
    case 'removePerson':
      return <RemovePersonPage id={id} />;
    case 'viewPerson':
      return <ViewPerson id={id} />;
    case 'conflicts':
      return <Conflicts />;
    case 'conflict':
      return <ConflictPage id={id} />;
    case 'refused':
      return <RefusedPage id={id} />;
    case 'history':
      return <History id={id} />;
    case 'unreadable':
      return <Unreadable id={id} />;
    case 'server':
      return <ServerPage />;
    case 'pair':
      return <Pair />;
    case 'serverAddress':
      return <ServerAddress />;
    case 'unpair':
      return <Unpair />;
    case 'unpairExposed':
      return <Unpair exposed />;
    case 'recovery':
      return <RecoveryPage />;
    case 'repair':
      return <Repair />;
    case 'settings':
      return <Settings />;
    case 'name':
      return <PublicName />;
    case 'password':
      return <Password member={false} />;
    case 'browsers':
      return <Browsers />;
    case 'conflictSettings':
      return <ConflictSettings />;
    case 'backup':
      return <Backup />;
    case 'about':
      return <About />;
    case 'myDevices':
      return <MyDevices />;
    case 'myDevice':
      return <MyDevicePage id={id} />;
    case 'myCalendars':
      return <MyCalendars />;
    case 'myPassword':
      return <Password member />;
    case 'setupPerson':
    case 'setupCalendar':
      return null;
  }
}

function Missing() {
  return (
    <>
      <Heading title={text.missing} />
      <Empty icon='info' title={text.missing} text={text.missingText}>
        <Link to={address('home')} style='secondary'>{text.start}</Link>
      </Empty>
    </>
  );
}

export type ThemeOwner = {
  current(): Theme;
  choose(theme: Theme): void;
};

function SignedInPages(props: {
  application: Application;
  person: (Session & { state: 'signed-in' })['person'];
  theme: ThemeOwner;
}) {
  const { navigation, session } = props.application;
  const place = track(navigation.place);
  const leaving = useTask();
  const route = createMemo(() =>
    allowedRoute(parseRoute(place()), props.person.role)
  );
  // Another page: the failed sign-out is old news.
  createEffect(route, () => leaving.clear(), { defer: true });
  const admin = () => props.person.role === 'admin';
  return (
    <>
      <Header
        person={props.person.name}
        tabs={currentTabs(props.person.role, route())}
        menu={
          <>
            <Show
              when={admin()}
              fallback={<Link to={address('myPassword')}>{text.password}</Link>}
            >
              <Link to={address('server')}>{text.server}</Link>
              <Link to={address('settings')}>{text.settings}</Link>
              <Show when={route()?.page === 'recovery'}>
                <Link to={address('recovery')}>{text.review}</Link>
              </Show>
            </Show>
            <Button
              style='plain'
              onPress={() =>
                navigation.ask(() => void leaving.run(session.signOut))}
            >
              {text.signOut}
            </Button>
            <ThemeChoice
              current={props.theme.current()}
              onChoose={props.theme.choose}
            />
          </>
        }
      />
      <main class='wrap'>
        <Show when={leaving.state().problem}>
          {(problem) => (
            <Notice
              tone='warn'
              title={text.stillIn}
              text={problem().message}
              answer
            />
          )}
        </Show>
        <Show when={route()} keyed fallback={<Missing />}>
          {(present) => <Page route={present} />}
        </Show>
      </main>
    </>
  );
}

const setupSteps: Partial<Record<PageName, SetupStep>> = {
  setupPerson: 'person',
  setupCalendar: 'calendar',
};

export function App(
  props: { application: Application; theme: ThemeOwner; spoken: () => string },
) {
  const { navigation, session } = props.application;
  const now = track(session.store);
  const place = track(navigation.place);
  const question = track(navigation.question);
  const unsaved = new Set<object>();
  let endGuard = () => {};
  let first = true;

  function formChanged(form: object, has: boolean): void {
    if (has) unsaved.add(form);
    else if (!unsaved.delete(form)) return;
    endGuard();
    if (unsaved.size) endGuard = navigation.protect(() => text.unsaved);
  }

  /** The window is named after the page, and the focus goes to it, except right after loading. */
  function opened(heading: HTMLHeadingElement): void {
    document.title = `${heading.textContent} / Altay`;
    if (!first) {
      scrollTo(0, 0);
      heading.focus({ preventScroll: true });
    }
    first = false;
  }

  const as = <S extends Session['state']>(state: S) => {
    const value = now();
    return value.state === state ? value as Session & { state: S } : null;
  };
  const idle = useTask();
  const setupStep = createMemo(() =>
    setupSteps[parseRoute(place())?.page ?? 'home'] ?? 'code'
  );

  return (
    <ApplicationContext value={props.application}>
      <PageOpened value={opened}>
        <Unsaved value={formChanged}>
          <Switch>
            <Match when={as('signed-in')}>
              {(signedIn) => (
                <SignedInPages
                  application={props.application}
                  person={signedIn().person}
                  theme={props.theme}
                />
              )}
            </Match>
            <Match when={as('signed-out')}>
              <SignIn />
            </Match>
            <Match when={as('setup')}>
              <Show when={setupStep()} keyed>
                {(step) => <Setup wanted={step} />}
              </Show>
            </Match>
            <Match when={as('unavailable')}>
              {(broken) => (
                <Unavailable
                  reason={broken().problem.message}
                  onAgain={() => void session.start()}
                />
              )}
            </Match>
          </Switch>
          <Show when={question()}>
            {(lost) => (
              <ConfirmDialog
                title={lost().title}
                text={lost().text}
                action={lost().leave}
                cancel={text.stay}
                danger
                task={idle.state()}
                onConfirm={navigation.leave}
                onClose={navigation.stay}
              />
            )}
          </Show>
        </Unsaved>
      </PageOpened>
      <div class='sr' role='status'>{props.spoken()}</div>
    </ApplicationContext>
  );
}
