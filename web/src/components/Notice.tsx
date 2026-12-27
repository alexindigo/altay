import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { Icon, type IconName } from './Icon.tsx';

export function Notice(props: {
  title: JSX.Element;
  text?: JSX.Element;
  /** One link or button, or `Actions` with the answers to a question. */
  action?: JSX.Element;
  tone?: 'info' | 'warn' | 'ok';
  /** It is the answer to something that was just done, so a screen reader says it at once. */
  answer?: boolean;
}) {
  const tone = () => props.tone ?? 'info';
  return (
    <div
      class={`notice ${tone()}`}
      role={props.answer ? 'alert' : undefined}
    >
      <Icon name={tone()} />
      <div>
        <strong>{props.title}</strong>
        <Show when={props.text}>
          <p>{props.text}</p>
        </Show>
      </div>
      {props.action}
    </div>
  );
}

export function Empty(props: {
  icon: IconName;
  title: string;
  text: string;
  children?: JSX.Element;
}) {
  return (
    <div class='panel empty'>
      <Icon name={props.icon} />
      <h2>{props.title}</h2>
      <p>{props.text}</p>
      {props.children}
    </div>
  );
}
