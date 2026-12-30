// Whether the copies are together. One panel for each public server, though there is never more than one yet.
import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import type { LinkView } from '../client/link.ts';
import { Icon, type IconName } from './Icon.tsx';

export type StatusLink = LinkView & {
  id: string;
  /** The name that apps use. */
  server: string | null;
  serverLabel: JSX.Element;
};

const text = {
  why: 'It keeps phones in sync away from home.',
  minutes: 'Last 30 minutes',
  strip: 'Checks over the last 30 minutes.',
  unknown: 'Outlines are minutes without a reading.',
  local:
    'Phones sync on your home network. An optional public server keeps them in sync when you are away.',
};

export function Status(props: {
  links: StatusLink[];
  /** What to offer while there is no public server. */
  localAction?: JSX.Element;
  /** What to offer with one. */
  action?: JSX.Element;
}) {
  return (
    <section class='panel status'>
      <For each={props.links} keyed={(link) => link.id}>
        {(link) => (
          <Show
            when={link().record}
            fallback={
              <>
                <State link={link()} icon='home' />
                <div class='between'>
                  <p>{text.local}</p>
                  {props.localAction}
                </div>
              </>
            }
          >
            {(record) => (
              <ServerLine
                link={link()}
                record={record()}
                action={props.action}
              />
            )}
          </Show>
        )}
      </For>
    </section>
  );
}

function State(props: { link: StatusLink; icon: IconName }) {
  return (
    <div class='between'>
      <h2>{props.link.title}</h2>
      <strong class='state'>
        <Icon name={props.icon} />
        {props.link.status}
      </strong>
    </div>
  );
}

/** From Home to one public server: the line between them, the checks, and the last 30 minutes. */
function ServerLine(props: {
  link: StatusLink;
  record: NonNullable<LinkView['record']>;
  action: JSX.Element;
}) {
  const look = () => props.link.look;
  const broken = () => look() === 'down' || look() === 'retry';
  const waits = () => look() === 'waits';
  return (
    <div
      class={[
        'server-line',
        {
          outage: look() === 'down',
          retry: look() === 'retry',
          first: look() === 'first',
          waits: waits(),
        },
      ]}
    >
      <State
        link={props.link}
        icon={waits()
          ? 'clock'
          : broken()
          ? 'warn'
          : look() === 'first'
          ? 'retry'
          : 'ok'}
      />
      <div class='crossing' aria-hidden='true'>
        <span class='station'>
          <Icon name='home' />Home
        </span>
        <span class='wire'>
          <Icon
            name={waits()
              ? 'clock'
              : look() === 'retry' || look() === 'first'
              ? 'retry'
              : broken()
              ? 'close'
              : 'ok'}
          />
        </span>
        <span class='station'>
          <Icon name='server' />Away
        </span>
      </div>
      <div class='between record'>
        <div>
          {props.link.serverLabel}
          <Show when={props.link.server}>{(name) => ` / ${name()}`}</Show>
          <small>{text.why}</small>
        </div>
        <div class='checks'>
          <div>
            <strong>{props.record.first}</strong>
            <Show when={props.record.second}>
              {(second) => <small>{second()}</small>}
            </Show>
          </div>
          {props.action}
        </div>
      </div>
      <div>
        <div
          class='strip'
          role='img'
          aria-label={`${text.strip} ${props.record.summary}`}
        >
          <For each={props.record.minutes} keyed={false}>
            {(minute) => (
              <i
                class={{
                  gap: minute() === 'down',
                  unknown: minute() === 'unknown',
                }}
              />
            )}
          </For>
        </div>
        <div class='between ticks'>
          <span>{props.record.from}</span>
          <span>{text.minutes}</span>
          <span>{props.record.to}</span>
        </div>
        <Show when={props.record.someUnknown}>
          <p class='ticks'>{text.unknown}</p>
        </Show>
      </div>
    </div>
  );
}
