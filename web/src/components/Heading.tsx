import type { JSX } from '@solidjs/web';
import { createContext, createEffect, Show, useContext } from 'solid-js';
import { Link } from './Link.tsx';

/** Told about the heading of each new page. The application gives it the focus and names the window after it. */
export const PageOpened = createContext<(heading: HTMLHeadingElement) => void>(
  () => {},
);

/** The `h1` of a page. */
export function Title(props: { children: JSX.Element }) {
  const opened = useContext(PageOpened);
  let heading!: HTMLHeadingElement;
  createEffect(() => true, () => opened(heading));
  return <h1 tabindex='-1' ref={heading}>{props.children}</h1>;
}

/** Every page has exactly one. */
export function Heading(props: {
  title: JSX.Element;
  back?: { to: string; label: string };
  children?: JSX.Element;
}) {
  return (
    <>
      <Show when={props.back}>
        {(back) => (
          <Link to={back().to} style='back' icon='back'>{back().label}</Link>
        )}
      </Show>
      <div class='heading'>
        <Title>{props.title}</Title>
        {props.children}
      </div>
    </>
  );
}

export function Section(props: {
  title: string;
  tool?: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <section class='section'>
      <div class='between'>
        <h2>{props.title}</h2>
        {props.tool}
      </div>
      {props.children}
    </section>
  );
}
