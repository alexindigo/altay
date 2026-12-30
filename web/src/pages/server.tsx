import { createSignal, Show, untrack } from 'solid-js';
import type { Certificate, Server } from '../../../src/admin/types.ts';
import { certificateReason } from '../../../src/net/certificate-reason.ts';
import { decodePairingCode } from '../../../src/net/pairing-code.ts';
import type { Problem } from '../client/api.ts';
import {
  describeLink,
  linkNotice,
  pairingWords,
  placeWords,
} from '../client/link.ts';
import { address } from '../client/routes.ts';
import { Confirmation } from '../components/Confirmation.tsx';
import {
  CheckBox,
  Field,
  Form,
  LongField,
  Outcome,
} from '../components/Form.tsx';
import { Heading, Section } from '../components/Heading.tsx';
import { Button, Link } from '../components/Link.tsx';
import { Notice } from '../components/Notice.tsx';
import { Disclosure, Panel } from '../components/Panel.tsx';
import { Row } from '../components/Row.tsx';
import { Status } from '../components/Status.tsx';
import {
  type PageResource,
  Ready,
  useApplication,
  useGo,
  useResource,
  useTask,
} from './support.tsx';

const text = {
  title: 'Public server',
  overview: 'Overview',
  explain:
    'The public server keeps phones in sync away from home. At home, the same name connects them directly to Altay.',
  one: 'One address, at home and away',
  carries:
    'It carries all calendars and address books. People and sharing stay under your control at home.',
  trust:
    'Choose a server that only you use, because it sees the data of a phone while the phone syncs.',
  pair: 'Pair a public server',
  connect: 'Connect from home',
  step1: 'Start Altay on the public server.',
  step2: 'Copy the whole pairing code from its startup log and paste it below.',
  code: 'Pairing code',
  paste: 'Paste the full code here',
  codeHint: 'The code works for 15 minutes.',
  codeFrom: (name: string) => `This code is from ${name}.`,
  where: 'Address of the public server',
  whereHint:
    'The address that you entered in the public DNS for the public name, such as 203.0.113.7.',
  pairAction: 'Pair server',
  pairing: 'Pairing...',
  paired: 'The public server is paired.',
  expired: 'This code no longer works',
  expiredText:
    'Get a fresh code from the public server that syncs phones away from home.',
  taken: 'This server is already paired',
  takenText:
    'It belongs to another Home, or to this one from before a restore. Start a fresh public server and use its code.',
  remove: 'Remove server',
  secure: 'Secure connections',
  certificate: 'Certificate',
  used: {
    server: 'Used at home and away',
    files: 'From files on the home machine',
  },
  valid: (date: string) => `Valid until ${date}`,
  noCertificate: 'There is no certificate yet',
  noCertificateText:
    'Phones need it to connect. Wait for it before adding a phone.',
  waiting: 'Waiting for the certificate',
  waitingText: 'Phones need it to connect. Wait for it before adding a phone.',
  failed: 'The certificate could not be renewed',
  failedNew: 'There is no valid certificate',
  works: (date: string) => `The current one still works until ${date}.`,
  mustWait: 'Phones cannot be set up until there is one.',
  checkName:
    'Check that the public name points to this server and that port 80 is reachable from the internet.',
  filesEnded: 'The certificate files have expired',
  renewFiles:
    'Replace the certificate files on the home machine. Phones cannot be set up until then. Altay reads the files again within 10 minutes.',
  reason: (words: string) => `The certificate service said: ${words}`,
  unreached:
    'The public server could not reach the certificate service. Check that it can connect to the internet and look up names. Altay tries again by itself.',
  untrusted:
    'Home does not know who issued the certificate of the public server, and keeps the one it has. Update Altay first. If that does not help, somebody else may be using the public server.',
  unusable:
    'The public server sent a certificate that does not fit. Home does not use it. Check the public name and the clocks of both machines.',
  again: 'Check again',
  name: 'Public name',
  noName: 'Not set',
  details: 'Details',
  address: 'Address',
  change: 'Change',
  changeAddress: 'Change address',
  enterAddress: 'Enter address',
  addressText:
    'Home connects to this address. Apps go on with the public name, and the pairing stays.',
  saveAddress: 'Save address',
  connecting: 'Connecting...',
  addressSaved: 'The address was changed.',
  checkNow: 'Check now',
  checking: 'Checking...',
  changes: 'Where are my changes?',
  changesText:
    'Both servers keep a copy, and both accept edits. Home checks in with the public server every 5 minutes, and at once when something changes at home. So a change made away can take up to 5 minutes to get home. If the public server cannot be reached, nothing is lost: they exchange their changes later.',
  removeTitle: 'Remove the public server?',
  removeText: (name: string) =>
    `The public server keeps phones in sync away from home. Home will stop waiting for it, even if it is offline. Changes made away that never reached Home will be lost, including from phones when they refresh. Apps will check the full list again. Make sure Home has its own certificate for ${name}.`,
  removeAction: 'Remove public server',
  accept: 'I understand that changes still waiting to reach Home will be lost.',
  removed: 'The public server was removed.',
  exposed: 'Somebody may have had access to it.',
  exposedText:
    'Phones at home may not connect until you pair a new public server. Afterwards, remove each device and add it again, so that it gets a new password.',
  removedExposed:
    'The public server was removed. Now remove each device and add it again.',
};

const back = () => ({ to: address('home'), label: text.overview });

/** The status panel of one server, from what Home says about it. */
export function useStatus() {
  const app = useApplication();
  return (
    { now, link, publicName }: Pick<Server, 'now' | 'link' | 'publicName'>,
    context: Parameters<typeof describeLink>[3] & { linked?: boolean } = {},
  ) => [{
    id: 'server',
    server: publicName,
    serverLabel: context.linked
      ? <Link to={address('server')} style='inline'>{text.title}</Link>
      : <strong>{text.title}</strong>,
    ...describeLink(link, now, app.formats, context),
  }];
}

/** Home checks in now. Whoever shows the state gets the new one. */
export function CheckNow(props: { onChecked: (server: Server) => void }) {
  const app = useApplication();
  const task = useTask();
  const check = () =>
    void task.run(async () => {
      props.onChecked(await app.call('POST /server/check'));
    });
  return (
    <>
      <Button busy={task.state().busy} onPress={check}>
        {task.state().busy ? text.checking : text.checkNow}
      </Button>
      <Outcome done={null} problem={task.state().problem?.message ?? null} />
    </>
  );
}

export function ServerPage() {
  const server = useResource((call) => call('GET /server'), { live: true });
  return (
    <Ready of={server}>
      {(data) => (
        <Show
          when={data().link.state !== 'none'}
          fallback={<WhyPage server={data()} resource={server} />}
        >
          <Paired server={data()} resource={server} />
        </Show>
      )}
    </Ready>
  );
}

function WhyPage(props: { server: Server; resource: PageResource<Server> }) {
  const status = useStatus();
  return (
    <>
      <Heading title={text.title} back={back()} />
      <Status links={status(props.server)} />
      <Show when={props.server.certificate.state !== 'ready'}>
        <Section title={text.secure}>
          <CertificateState
            certificate={props.server.certificate}
            onCheck={() => void props.resource.load()}
          />
        </Section>
      </Show>
      <Panel title={text.one}>
        <p>{text.explain} {text.carries}</p>
        <p>{text.trust}</p>
        <Link to={address('pair')} style='primary' icon='server'>
          {text.pair}
        </Link>
      </Panel>
    </>
  );
}

function Paired(props: { server: Server; resource: PageResource<Server> }) {
  const status = useStatus();
  const place = () => {
    const { link } = props.server;
    return link.state === 'none' ? null : placeWords(link);
  };
  return (
    <>
      <Heading title={text.title} back={back()}>
        <Link to={address('unpair')} style='remove'>{text.remove}</Link>
      </Heading>
      <Status
        links={status(props.server, {
          certificate: props.server.certificate.state,
        })}
        action={<CheckNow onChecked={props.resource.accept} />}
      />
      <Show when={linkNotice(props.server.link)}>
        {(words) => (
          <Notice
            tone='warn'
            title={words().title}
            text={words().text}
            action={
              <Show when={words().leadsTo}>
                {(page) => (
                  <Link to={address(page())}>
                    {page() === 'home'
                      ? text.overview
                      : place() === null
                      ? text.enterAddress
                      : text.changeAddress}
                  </Link>
                )}
              </Show>
            }
          />
        )}
      </Show>
      <Section title={text.secure}>
        <CertificateState
          certificate={props.server.certificate}
          onCheck={() => void props.resource.load()}
        />
        <Row
          icon='server'
          title={text.name}
          note={props.server.publicName ?? text.noName}
          end={
            <Link to={address('name')} label={`${text.name}, details`}>
              {text.details}
            </Link>
          }
        />
        <Row
          icon='server'
          title={text.address}
          note={place() ?? text.noName}
          end={
            <Link
              to={address('serverAddress')}
              label={`${text.where}, change`}
            >
              {text.change}
            </Link>
          }
        />
      </Section>
      <Disclosure title={text.changes}>
        <p>{text.changesText}</p>
      </Disclosure>
    </>
  );
}

function CertificateState(props: {
  certificate: Certificate;
  onCheck(): void;
}) {
  const { formats } = useApplication();
  const check = () => (
    <Button style='plain' onPress={() => props.onCheck()}>{text.again}</Button>
  );
  const state = () => {
    const now = props.certificate;
    if (now.state === 'ready') {
      return (
        <Row
          icon='lock'
          title={text.certificate}
          note={text.used[now.source]}
          value={text.valid(formats.date(now.validUntil))}
        />
      );
    }
    if (now.state === 'failed') {
      return (
        <Notice
          tone='warn'
          title={failedTitle(now)}
          text={failedWords(now, formats.date)}
          action={check()}
        />
      );
    }
    return now.state === 'waiting'
      ? (
        <Notice
          title={text.waiting}
          text={text.waitingText}
          action={check()}
        />
      )
      : (
        <Notice
          tone='warn'
          title={text.noCertificate}
          text={text.noCertificateText}
          action={check()}
        />
      );
  };
  return <>{state()}</>;
}

type Failed = Certificate & { state: 'failed' };

export function failedTitle({ source, validUntil }: Failed): string {
  if (source === 'files') return text.filesEnded;
  return validUntil === null ? text.failedNew : text.failed;
}

export function failedWords(
  { source, validUntil, reason }: Failed,
  date: (at: number) => string,
): string {
  if (source === 'files') return text.renewFiles;
  return [
    validUntil === null ? text.mustWait : text.works(date(validUntil)),
    ...reason === 'unusable'
      ? [text.unusable]
      : reason === 'untrusted'
      ? [text.untrusted]
      : reason === 'transport'
      ? [text.unreached]
      : [
        text.checkName,
        reason && (certificateReason(reason) ?? text.reason(reason)),
      ],
  ].filter(Boolean).join(' ');
}

/** What to say above the form. The others are said beside the button. */
function pairingNotice(
  problem: Problem | null,
  tried: { address: string; port: number | null },
): { title: string; text: string } | null {
  if (
    problem?.code === 'server_unreachable' || problem?.code === 'wrong_server'
  ) return pairingWords(problem.code, tried.address, tried.port);
  if (problem?.code === 'pairing_expired') {
    return { title: text.expired, text: text.expiredText };
  }
  if (problem?.code === 'server_taken') {
    return { title: text.taken, text: text.takenText };
  }
  return null;
}

export function Pair() {
  const app = useApplication();
  const go = useGo();
  const task = useTask();
  /** The name in the code, so that the admin sees whose it is. */
  const [name, setName] = createSignal<string | null>(null);
  const [tried, setTried] = createSignal<{
    address: string;
    port: number | null;
  }>({ address: '', port: null });
  const notice = () => pairingNotice(task.state().problem, tried());
  function pair(code: string, typed: string): void {
    setTried({ address: typed, port: decodePairingCode(code)?.port ?? null });
    void task.run(async () => {
      await app.call('POST /server', { body: { code, address: typed } });
      app.announce(text.paired);
      go(address('server'));
    });
  }
  return (
    <>
      <Heading
        title={text.pair}
        back={{ to: address('server'), label: text.title }}
      />
      <Show when={notice()} fallback={<p>{text.explain}</p>}>
        {(words) => (
          <Notice
            tone='warn'
            title={words().title}
            text={words().text}
            answer
          />
        )}
      </Show>
      <Panel title={text.connect}>
        <Form
          task={notice() ? { ...task.state(), problem: null } : task.state()}
          submit={text.pairAction}
          busy={text.pairing}
          cancel={address('server')}
          onSubmit={(value) =>
            pair(value('code').trim(), value('address').trim())}
        >
          <ol>
            <li>{text.step1}</li>
            <li>{text.step2}</li>
          </ol>
          <LongField
            label={text.code}
            name='code'
            placeholder={text.paste}
            hint={[name() && text.codeFrom(name()!), text.codeHint]
              .filter(Boolean).join(' ')}
            onInput={(code) => setName(decodePairingCode(code)?.name ?? null)}
          />
          <Field label={text.where} name='address' hint={text.whereHint} />
        </Form>
      </Panel>
    </>
  );
}

/** Where Home finds the public server that it is paired with. */
export function ServerAddress() {
  const app = useApplication();
  const go = useGo();
  const server = useResource((call) => call('GET /server'));
  const task = useTask();
  const present = (link: Server['link']) =>
    link.state === 'none' ? '' : link.address ?? '';
  return (
    <Ready of={server}>
      {(data) => (
        <>
          <Heading
            title={text.where}
            back={{ to: address('server'), label: text.title }}
          />
          <Panel title={text.connect}>
            <p>{text.addressText}</p>
            <Form
              task={task.state()}
              submit={text.saveAddress}
              busy={text.connecting}
              cancel={address('server')}
              onSubmit={(value) =>
                task.run(async () => {
                  await app.call('PUT /server/address', {
                    body: { address: value('address').trim() },
                  });
                  app.announce(text.addressSaved);
                  go(address('server'));
                })}
            >
              <Field
                label={text.address}
                name='address'
                value={present(data().link)}
                hint={text.whereHint}
              />
            </Form>
          </Panel>
        </>
      )}
    </Ready>
  );
}

/** `exposed`: somebody may have had access to the server. The admin can still change it. */
export function Unpair(props: { exposed?: boolean }) {
  const app = useApplication();
  const go = useGo();
  const server = useResource((call) => call('GET /server'));
  const task = useTask();
  const [exposed, setExposed] = createSignal(
    untrack(() => props.exposed) ?? false,
  );
  function remove(): void {
    void task.run(async () => {
      const isExposed = exposed();
      await app.call('DELETE /server', { body: { exposed: isExposed } });
      app.announce(isExposed ? text.removedExposed : text.removed);
      go(address(isExposed ? 'devices' : 'home'));
    });
  }
  return (
    <Ready of={server}>
      {(data) => (
        <Confirmation
          title={text.removeTitle}
          back={{ to: address('server'), label: text.title }}
          text={text.removeText(data().publicName ?? 'the public name')}
          action={text.removeAction}
          accept={text.accept}
          task={task.state()}
          onConfirm={remove}
        >
          <CheckBox
            name='exposed'
            checked={exposed()}
            onChange={setExposed}
          >
            {text.exposed}
          </CheckBox>
          <Show when={exposed()}>
            <p>{text.exposedText}</p>
          </Show>
        </Confirmation>
      )}
    </Ready>
  );
}
