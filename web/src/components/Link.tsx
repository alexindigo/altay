// Links for places, buttons for operations.
import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { Icon, type IconName } from './Icon.tsx';

export type Style = 'primary' | 'secondary' | 'danger' | 'remove' | 'plain';

export function Link(props: {
  to: string;
  style?: Style | 'inline' | 'back' | 'tab';
  icon?: IconName;
  /** The whole action, where the visible words need the row to be understood. */
  label?: string;
  current?: boolean;
  after?: IconName;
  children: JSX.Element;
}) {
  return (
    <a
      class={props.style}
      href={props.to}
      aria-label={props.label}
      aria-current={props.current ? 'page' : undefined}
    >
      <Show when={props.icon}>{(name) => <Icon name={name()} />}</Show>
      {props.children}
      <Show when={props.after}>{(name) => <Icon name={name()} />}</Show>
    </a>
  );
}

/** A page of somebody else, in a window of its own: this one stays, and does not say where it came from. */
export function Outside(props: { to: string; children: JSX.Element }) {
  return (
    <a class='inline' href={props.to} target='_blank' rel='noreferrer'>
      {props.children}
    </a>
  );
}

export function Button(props: {
  onPress(button: HTMLButtonElement): void;
  style?: Style;
  icon?: IconName;
  label?: string;
  busy?: boolean;
  disabled?: boolean;
  children: JSX.Element;
}) {
  return (
    <button
      type='button'
      class={props.style ?? 'secondary'}
      aria-label={props.label}
      aria-disabled={props.busy ? 'true' : undefined}
      disabled={props.disabled}
      onClick={(event) => {
        if (!props.busy) props.onPress(event.currentTarget);
      }}
    >
      <Show when={props.icon}>{(name) => <Icon name={name()} />}</Show>
      {props.children}
    </button>
  );
}

export function Actions(props: { children: JSX.Element }) {
  return <div class='actions'>{props.children}</div>;
}
