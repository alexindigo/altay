// Asking before something that cannot be undone: a page of its own, or a dialog above the page.
import type { JSX } from '@solidjs/web';
import { createEffect, createUniqueId, onCleanup, Show } from 'solid-js';
import type { TaskState } from '../client/task.ts';
import { Acknowledge, Form, Outcome } from './Form.tsx';
import { Heading } from './Heading.tsx';
import { Button } from './Link.tsx';
import { Panel } from './Panel.tsx';

export function Confirmation(props: {
  title: string;
  back: { to: string; label: string };
  text: JSX.Element;
  action: string;
  busy?: string;
  /** What has to be accepted, when something is lost for good. */
  accept?: string;
  task: TaskState;
  onConfirm(form: HTMLFormElement): void;
  children?: JSX.Element;
}) {
  return (
    <>
      <Heading title={props.title} back={props.back} />
      <Panel title='Before you continue'>
        <Form
          task={props.task}
          submit={props.action}
          busy={props.busy ?? 'Removing...'}
          style='danger'
          cancel={props.back.to}
          onSubmit={(_value, form) => props.onConfirm(form)}
        >
          <p>{props.text}</p>
          {props.children}
          <Show when={props.accept}>
            {(accept) => <Acknowledge>{accept()}</Acknowledge>}
          </Show>
        </Form>
      </Panel>
    </>
  );
}

/** Opens at once. Escape and Cancel close it, and the focus goes back to where it was. */
export function ConfirmDialog(props: {
  title: string;
  text: string;
  action: string;
  cancel?: string;
  danger?: boolean;
  task: TaskState;
  onConfirm(): void;
  onClose(): void;
}) {
  const id = createUniqueId();
  let dialog!: HTMLDialogElement;
  createEffect(() => true, () => dialog.showModal());
  onCleanup(() => dialog.close());
  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-text`}
      onCancel={(event) => {
        event.preventDefault();
        if (!props.task.busy) props.onClose();
      }}
    >
      <h2 id={`${id}-title`}>{props.title}</h2>
      <p id={`${id}-text`}>{props.text}</p>
      <div class='actions'>
        <Button
          style={props.danger ? 'danger' : 'primary'}
          busy={props.task.busy}
          onPress={() => props.onConfirm()}
        >
          {props.action}
        </Button>
        <Button onPress={() => props.onClose()} busy={props.task.busy}>
          {props.cancel ?? 'Cancel'}
        </Button>
        <Outcome done={null} problem={props.task.problem?.message ?? null} />
      </div>
    </dialog>
  );
}
