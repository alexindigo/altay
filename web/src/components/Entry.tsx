// The pages before anybody is signed in: one form, no navigation.
import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { Brand } from './Header.tsx';
import { Title } from './Heading.tsx';
import { Landscape } from './Landscape.tsx';

export function Entry(props: {
  title: string;
  /** Only the first setup has steps, and the landscape. */
  step?: string;
  children: JSX.Element;
}) {
  return (
    <main class='entry'>
      <Show when={props.step} fallback={<Brand />}>
        <Landscape />
      </Show>
      <section class='panel'>
        <Show when={props.step}>
          <div class='between'>
            <Brand />
            <strong class='dateline'>{props.step}</strong>
          </div>
        </Show>
        <Title>{props.title}</Title>
        {props.children}
      </section>
    </main>
  );
}
