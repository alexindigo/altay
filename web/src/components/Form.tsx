// Forms keep what was typed until it is saved, say what is wrong beside the field, and never send twice.
import type { JSX } from '@solidjs/web';
import {
  createContext,
  createEffect,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  onSettled,
  Show,
  useContext,
} from 'solid-js';
import type { FieldName } from '../../../src/admin/types.ts';
import { MAX_NAME } from '../../../src/admin/types.ts';
import type { TaskState } from '../client/task.ts';
import { type Choice, Dropdown } from './Dropdown.tsx';
import { Link, type Style } from './Link.tsx';

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const text = {
  missing: 'Fill this in.',
  unchecked: 'Confirm this first.',
  wrong: 'Check this value.',
};

/** Which fields are wrong, and why. */
const Problems = createContext<(name: string) => string | undefined>(() =>
  undefined
);

/** Told by each form whether it has something that is not saved. The application decides what follows. */
export const Unsaved = createContext<(form: object, unsaved: boolean) => void>(
  () => {},
);

function problemOfControl(control: Control): string | null {
  if (!control.willValidate) return null;
  const blank = control.required && !control.value.trim() &&
    control.type !== 'password' && !control.validity.badInput;
  if (control.checkValidity() && !blank) return null;
  if (blank || (control.validity.valueMissing && !control.validity.badInput)) {
    return control.type === 'checkbox' ? text.unchecked : text.missing;
  }
  if (control.validity.customError) return control.validationMessage;
  return control.dataset.wrong ?? text.wrong;
}

const contentOf = (form: HTMLFormElement) =>
  JSON.stringify([...new FormData(form)].map(([name, value]) => [name, value]));

export function Form(props: {
  task: TaskState;
  submit: string;
  busy?: string;
  style?: Style;
  cancel?: string;
  label?: string;
  /** Empties the fields after it worked, for passwords. */
  clears?: boolean;
  onSubmit(value: (name: FieldName) => string, form: HTMLFormElement): unknown;
  children: JSX.Element;
}) {
  const unsaved = useContext(Unsaved);
  const [wrong, setWrong] = createSignal<Record<string, string>>({});
  const id = {};
  let form!: HTMLFormElement;
  let saved = '';
  let sent = '';

  function controls(): Control[] {
    return [...form.elements].filter((element): element is Control =>
      'name' in element && element.name !== '' && 'validity' in element
    );
  }

  function show(problems: Record<string, string>): void {
    setWrong(problems);
    controls().find(({ name }) => name in problems)?.focus();
  }

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (props.task.busy) return;
    const problems: Record<string, string> = {};
    for (const control of controls()) {
      const problem = problemOfControl(control);
      if (problem) problems[control.name] ??= problem;
    }
    show(problems);
    if (Object.keys(problems).length) return;
    const data = new FormData(form);
    sent = contentOf(form);
    props.onSubmit((name) => String(data.get(name) ?? ''), form);
  }

  // After the fields have been filled.
  onSettled(() => {
    saved = contentOf(form);
  });
  createEffect(() => props.task.problem, (problem) => {
    if (problem?.field) show({ [problem.field]: problem.message });
  });
  createEffect(() => props.task.done, (done) => {
    if (done === null) return;
    // What was typed since then is not saved.
    const typed = contentOf(form) !== sent;
    if (props.clears && !typed) form.reset();
    saved = typed ? sent : contentOf(form);
    unsaved(id, typed);
  });
  onCleanup(() => unsaved(id, false));

  const general = () => {
    const problem = props.task.problem;
    if (!problem) return null;
    const beside = problem.field &&
      controls().some(({ name }) => name === problem.field);
    return beside ? null : problem.message;
  };

  return (
    <form
      ref={form}
      novalidate
      aria-label={props.label}
      onSubmit={submit}
      onInput={() => unsaved(id, contentOf(form) !== saved)}
    >
      <Problems value={(name) => wrong()[name]}>
        {props.children}
      </Problems>
      <div class='actions'>
        <button
          class={props.style ?? 'primary'}
          type='submit'
          aria-disabled={props.task.busy ? 'true' : undefined}
        >
          {props.task.busy ? props.busy ?? 'Saving...' : props.submit}
        </button>
        <Show when={props.cancel}>{(to) => <Link to={to()}>Cancel</Link>}</Show>
        <Outcome done={props.task.done} problem={general()} />
      </div>
    </form>
  );
}

/** What came of an operation, for eyes and for a screen reader. */
export function Outcome(
  props: { done: string | null; problem: string | null },
) {
  return (
    <>
      <span role='status' class='outcome'>{props.done}</span>
      <span role='alert' class='outcome problem'>{props.problem}</span>
    </>
  );
}

type Labelled = { label: string; name: FieldName | 'confirm'; hint?: string };

/** The parts around every control: its label, its hint, and what is wrong with it. */
function Labels(
  props: Labelled & {
    control(ids: {
      id: string;
      described: string | undefined;
      invalid: 'true' | undefined;
    }): JSX.Element;
  },
) {
  const id = createUniqueId();
  const problem = useContext(Problems);
  const wrong = () => problem(props.name);
  return (
    <div class='field'>
      <label for={id}>{props.label}</label>
      {props.control({
        id,
        get described() {
          return [props.hint && `${id}-hint`, wrong() && `${id}-problem`]
            .filter(Boolean).join(' ') || undefined;
        },
        get invalid() {
          return wrong() ? 'true' as const : undefined;
        },
      })}
      <Show when={wrong()}>
        <small class='problem' id={`${id}-problem`}>{wrong()}</small>
      </Show>
      <Show when={props.hint}>
        <small id={`${id}-hint`}>{props.hint}</small>
      </Show>
    </div>
  );
}

export function Field(
  props: Labelled & {
    value?: string;
    /** A number is a whole one, from 1. */
    type?: 'text' | 'password' | 'number';
    optional?: boolean;
    autocomplete?: string;
    pattern?: RegExp;
    /** What to say when `pattern` does not fit. */
    wrong?: string;
    disabled?: boolean;
  },
) {
  let input!: HTMLInputElement;
  /** Only at the start and when the saved value changes, and never over something that was typed. */
  createEffect(() => props.value ?? '', (value, before = '') => {
    if (input.value === before) input.value = value;
  });
  return (
    <Labels
      {...props}
      control={(ids) => (
        <input
          ref={input}
          id={ids.id}
          name={props.name}
          type={props.type ?? 'text'}
          required={!props.optional}
          min={props.type === 'number' ? 1 : undefined}
          step={props.type === 'number' ? 1 : undefined}
          disabled={props.disabled}
          maxlength={props.type === 'password' ? 1000 : MAX_NAME}
          onInput={(event) => {
            // Not the attribute: browsers read a pattern by other rules than the rest of the program.
            const { value } = event.currentTarget;
            const fits = !value || (props.pattern?.test(value) ?? true);
            event.currentTarget.setCustomValidity(
              fits ? '' : props.wrong ?? text.wrong,
            );
          }}
          autocomplete={props.autocomplete ?? 'off'}
          data-wrong={props.wrong}
          autocapitalize='none'
          spellcheck={props.type === 'password' ? 'false' : undefined}
          aria-invalid={ids.invalid}
          aria-describedby={ids.described}
        />
      )}
    />
  );
}

export function LongField(
  props: Labelled & {
    placeholder?: string;
    onInput?(value: string): void;
  },
) {
  return (
    <Labels
      {...props}
      control={(ids) => (
        <div class='frame'>
          <textarea
            id={ids.id}
            name={props.name}
            rows='3'
            required
            autocomplete='off'
            autocapitalize='none'
            spellcheck='false'
            placeholder={props.placeholder}
            onInput={(event) => props.onInput?.(event.currentTarget.value)}
            aria-invalid={ids.invalid}
            aria-describedby={ids.described}
          />
        </div>
      )}
    />
  );
}

/** Like `Field`, for a text that can be wider than a phone: it goes on in the next line, so that all of it is seen. */
export function WideField(props: Labelled) {
  const [typed, setTyped] = createSignal('');
  return (
    <Labels
      {...props}
      control={(ids) => (
        <div class='frame grows' data-typed={typed()}>
          <textarea
            id={ids.id}
            name={props.name}
            rows='1'
            required
            maxlength={MAX_NAME}
            autocomplete='off'
            autocapitalize='none'
            spellcheck='false'
            onInput={(event) => {
              const { currentTarget: field } = event;
              // One comes along when a whole line is copied.
              if (/[\r\n]/.test(field.value)) {
                field.value = field.value.replace(/[\r\n]+/g, '');
              }
              setTyped(field.value);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.isComposing) return;
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }}
            aria-invalid={ids.invalid}
            aria-describedby={ids.described}
          />
        </div>
      )}
    />
  );
}

export function Select(
  props: Labelled & {
    options: Choice[];
    value?: string;
    onChoose?(value: string): void;
  },
) {
  return (
    <Labels
      {...props}
      control={(ids) => (
        <Dropdown
          id={ids.id}
          name={props.name}
          options={props.options}
          value={props.value}
          invalid={ids.invalid}
          described={ids.described}
          onChoose={props.onChoose}
        />
      )}
    />
  );
}

export function RadioGroup(
  props: { legend: string; name: string; options: Choice[] },
) {
  return (
    <fieldset>
      <legend>{props.legend}</legend>
      <For each={props.options}>
        {(option, index) => (
          <label class='pick'>
            <input
              type='radio'
              name={props.name}
              value={option.value}
              checked={index() === 0}
            />
            {option.text}
          </label>
        )}
      </For>
    </fieldset>
  );
}

/** Something that can be true or not. */
export function CheckBox(
  props: {
    name: string;
    /** At the start. */
    checked?: boolean;
    onChange(checked: boolean): void;
    children: JSX.Element;
  },
) {
  return (
    <label class='pick'>
      <input
        type='checkbox'
        name={props.name}
        checked={props.checked}
        onChange={(event) => props.onChange(event.currentTarget.checked)}
      />
      <span>{props.children}</span>
    </label>
  );
}

/** For something that cannot be undone. */
export function Acknowledge(props: { children: JSX.Element }) {
  const problem = useContext(Problems);
  const id = createUniqueId();
  return (
    <div>
      <label class='pick'>
        <input
          type='checkbox'
          name='confirm'
          required
          aria-invalid={problem('confirm') ? 'true' : undefined}
          aria-describedby={problem('confirm') ? id : undefined}
        />
        <span>{props.children}</span>
      </label>
      <Show when={problem('confirm')}>
        <small class='problem' id={id}>{problem('confirm')}</small>
      </Show>
    </div>
  );
}

export function Fields(props: { children: JSX.Element }) {
  return <div class='fields'>{props.children}</div>;
}
