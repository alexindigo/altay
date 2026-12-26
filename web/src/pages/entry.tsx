// Signing in, and the first setup.
import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import { colors } from '../client/colors.ts';
import { address } from '../client/routes.ts';
import { type SetupStep, stepOfProblem } from '../client/setup.ts';
import { Entry } from '../components/Entry.tsx';
import { Field, Form } from '../components/Form.tsx';
import { Button } from '../components/Link.tsx';
import { Notice } from '../components/Notice.tsx';
import { CollectionFields } from '../components/Sharing.tsx';
import { UsernameField } from './people.tsx';
import { useApplication, useTask } from './support.tsx';

const text = {
  signIn: 'Sign in at home',
  which: 'Use your web password, not a device password.',
  username: 'Username',
  password: 'Web password',
  submit: 'Sign in',
  busy: 'Signing in...',
  paused: 'Sign-in is paused',
  pausedText: (when: string) =>
    `There have been 10 unsuccessful tries. Try again at ${when}.`,
  setupPaused: 'Setup is paused',
  unavailable: 'Home does not answer',
  again: 'Try again',
  step: (number: number) => `First setup / ${number} of 3`,
  welcome: 'Welcome to Altay',
  welcomeText:
    'Start on your home network. Copy the one-time setup code from the startup log on your home machine.',
  code: 'One-time code',
  codeHint: 'Keep this code private.',
  next: 'Continue',
  checking: 'Checking...',
  account: 'Your account',
  accountText:
    'You will be the first admin. You can add family members and manage sharing.',
  fullName: 'Full name',
  passwordHint: 'Use this to sign in here. Apps get separate passwords.',
  calendar: 'Your first calendar',
  calendarText:
    'Altay starts you with an events calendar and a private address book. Add tasks in a separate calendar later.',
  finish: 'Finish setup',
  finishing: 'Setting up...',
  ready: 'Altay is ready.',
};

/** Until when Home refuses more tries, or `null`. It ends by itself. */
function usePause() {
  const app = useApplication();
  const [until, setUntil] = createSignal<number | null>(null);
  let timer = 0;
  onCleanup(() => clearTimeout(timer));
  function pause(retryAt: number | null): void {
    clearTimeout(timer);
    setUntil(retryAt);
    if (retryAt === null) return;
    timer = setTimeout(
      () => setUntil(null),
      Math.min(Math.max(retryAt - app.now(), 0) + 500, 2 ** 31 - 1),
    );
  }
  return { until, pause };
}

export function SignIn() {
  const app = useApplication();
  const task = useTask();
  const { until, pause } = usePause();
  const [username, setUsername] = createSignal('');
  return (
    <Entry title={text.signIn}>
      <Show
        when={until()}
        fallback={
          <>
            <p>{text.which}</p>
            <Form
              task={task.state()}
              submit={text.submit}
              busy={text.busy}
              onSubmit={async (value) => {
                setUsername(value('username'));
                await task.run(() =>
                  app.session.signIn(value('username'), value('password'))
                );
                const problem = task.state().problem;
                if (problem?.code === 'paused') pause(problem.retryAt);
              }}
            >
              <Field
                label={text.username}
                name='username'
                value={username()}
                autocomplete='username'
              />
              <Field
                label={text.password}
                name='password'
                type='password'
                autocomplete='current-password'
              />
            </Form>
          </>
        }
      >
        {(at) => (
          <>
            <Notice
              tone='warn'
              title={text.paused}
              text={text.pausedText(app.formats.moment(at(), app.now()))}
            />
            <fieldset disabled class='stack'>
              <Field label={text.username} name='username' value={username()} />
              <Field label={text.password} name='password' type='password' />
              <button type='button' class='primary' disabled>
                {text.submit}
              </button>
            </fieldset>
          </>
        )}
      </Show>
    </Entry>
  );
}

export function Unavailable(props: { reason: string; onAgain(): void }) {
  return (
    <Entry title={text.unavailable}>
      <p>{props.reason}</p>
      <Button style='primary' onPress={() => props.onAgain()}>
        {text.again}
      </Button>
    </Entry>
  );
}

const places: Record<SetupStep, string> = {
  code: address('home'),
  person: address('setupPerson'),
  calendar: address('setupCalendar'),
};

export function Setup(props: { wanted: SetupStep }) {
  const app = useApplication();
  const step = app.setup.reachable(props.wanted);
  // A step that is not possible yet is not left in the address.
  createEffect(() => true, () => {
    if (step !== props.wanted) app.navigation.replace(places[step]);
  });
  const Step = { code: CodeStep, person: PersonStep, calendar: CalendarStep };
  const Present = Step[step];
  return <Present />;
}

function go(app: ReturnType<typeof useApplication>, step: SetupStep): void {
  app.navigation.release();
  app.navigation.open(places[step]);
}

function CodeStep() {
  const app = useApplication();
  const task = useTask(app.setup.takeProblem());
  return (
    <Entry
      title={text.welcome}
      step={text.step(1)}
    >
      <p>{text.welcomeText}</p>
      <Form
        task={task.state()}
        submit={text.next}
        busy={text.checking}
        onSubmit={(value) =>
          task.run(async () => {
            const code = value('code').trim();
            await app.call('POST /setup/code', { body: { code } });
            app.setup.setCode(code);
            go(app, 'person');
          })}
      >
        <Field label={text.code} name='code' hint={text.codeHint} />
      </Form>
    </Entry>
  );
}

function PersonStep() {
  const app = useApplication();
  const task = useTask(app.setup.takeProblem());
  const before = app.setup.person();
  return (
    <Entry
      title={text.account}
      step={text.step(2)}
    >
      <p>{text.accountText}</p>
      <Form
        task={task.state()}
        submit={text.next}
        onSubmit={(value) => {
          app.setup.setPerson({
            name: value('name'),
            username: value('username'),
            password: value('password'),
          });
          go(app, 'calendar');
        }}
      >
        <Field
          label={text.fullName}
          name='name'
          value={before?.name}
          autocomplete='name'
        />
        <UsernameField value={before?.username} own />
        <Field
          label={text.password}
          name='password'
          type='password'
          autocomplete='new-password'
          hint={text.passwordHint}
        />
      </Form>
    </Entry>
  );
}

function CalendarStep() {
  const app = useApplication();
  const task = useTask();
  return (
    <Entry
      title={text.calendar}
      step={text.step(3)}
    >
      <Form
        task={task.state()}
        submit={text.finish}
        busy={text.finishing}
        onSubmit={async (value) => {
          const worked = await task.run(async () => {
            const signedIn = await app.call('POST /setup', {
              body: app.setup.request({
                name: value('name'),
                color: value('color'),
              }),
            });
            app.setup.clear();
            app.navigation.release();
            app.navigation.replace(address('home'));
            app.announce(text.ready);
            app.session.begin(signedIn);
          });
          const problem = task.state().problem;
          if (worked || !problem) return;
          const at = stepOfProblem(problem);
          if (at !== 'calendar') {
            app.setup.setProblem(problem);
            go(app, at);
          }
        }}
      >
        <CollectionFields color={colors[0].value} />
        <p>{text.calendarText}</p>
      </Form>
    </Entry>
  );
}
