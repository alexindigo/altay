import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { dotLook } from '../client/colors.ts';
import { initials } from '../client/format.ts';
import { Icon, type IconName } from './Icon.tsx';

/** One line of a list. Cells that are not used are left out, and the others take their room. */
export function Row(props: {
  title: JSX.Element;
  note?: JSX.Element;
  value?: JSX.Element;
  end?: JSX.Element;
  icon?: IconName;
  /** Initials instead of an icon. */
  person?: string;
}) {
  return (
    <div class='row'>
      <Show when={props.person}>
        {(name) => <Avatar name={name()} />}
      </Show>
      <Show when={props.icon}>
        {(name) => (
          <span class='tile'>
            <Icon name={name()} />
          </span>
        )}
      </Show>
      <div class='identity'>
        <strong>{props.title}</strong>
        <Show when={props.note}>
          <small>{props.note}</small>
        </Show>
      </div>
      <Show when={props.value}>
        <span class='value'>{props.value}</span>
      </Show>
      <Show when={props.end}>
        <div class='end'>{props.end}</div>
      </Show>
    </div>
  );
}

export function Avatar(props: { name: string }) {
  return <span class='avatar' aria-hidden='true'>{initials(props.name)}</span>;
}

/** The color of a calendar. Its name always stands beside it. */
export function Dot(props: { color: string | null }) {
  const look = () => dotLook(props.color);
  return (
    <span
      class={`dot ${look().tone}`}
      style={{ 'background-color': look().custom ?? undefined }}
      aria-hidden='true'
    />
  );
}

export function Named(props: { color: string | null; name: string }) {
  return (
    <>
      <Dot color={props.color} />
      {props.name}
    </>
  );
}
