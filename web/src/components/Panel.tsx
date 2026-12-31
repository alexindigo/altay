import type { JSX } from '@solidjs/web';

export function Panel(props: {
  title: JSX.Element;
  tool?: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <section class='panel'>
      <div class='between'>
        <h2>{props.title}</h2>
        {props.tool}
      </div>
      {props.children}
    </section>
  );
}

/** For an explanation or an operation that is seldom needed. */
export function Disclosure(
  props: { title: string; onOpen?(): void; children: JSX.Element },
) {
  return (
    <details
      class='fold'
      onToggle={(event) => {
        if (event.currentTarget.open) props.onOpen?.();
      }}
    >
      <summary>{props.title}</summary>
      {props.children}
    </details>
  );
}
