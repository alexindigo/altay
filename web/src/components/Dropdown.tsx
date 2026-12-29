import { For } from 'solid-js';
import { Icon } from './Icon.tsx';

export type Choice = { value: string; text: string };

/**
 * The only list to choose from. It stays the browser's own, only its arrow is ours: the browser puts its arrow at the
 * edge and ignores the padding of the field. The list lies below the arrow too, so a click there opens it.
 */
export function Dropdown(props: {
  id: string;
  name?: string;
  options: Choice[];
  value?: string;
  invalid?: 'true';
  described?: string;
  onChoose?(value: string): void;
}) {
  return (
    <div class='frame'>
      <select
        id={props.id}
        name={props.name}
        aria-invalid={props.invalid}
        aria-describedby={props.described}
        onChange={(event) => props.onChoose?.(event.currentTarget.value)}
      >
        <For each={props.options}>
          {(option) => (
            <option
              value={option.value}
              selected={option.value === props.value}
            >
              {option.text}
            </option>
          )}
        </For>
      </select>
      <Icon name='more' />
    </div>
  );
}
