import { For, Show } from 'solid-js';
import type { ItemView } from '../../../src/admin/types.ts';
import type { Fact, Headline } from '../client/versions.ts';
import { itemTitle } from '../client/versions.ts';
import { Icon } from './Icon.tsx';
import { Actions, Button } from './Link.tsx';
import { Panel } from './Panel.tsx';
import { Dot } from './Row.tsx';

/** Which event, task or contact this is about. */
export function ItemHead(props: { item: ItemView; date: string | null }) {
  return (
    <Panel title={itemTitle(props.item)}>
      <p>
        <Dot color={props.item.collection.color} />
        {[props.item.collection.name, props.date].filter(Boolean).join(' / ')}
      </p>
    </Panel>
  );
}

export type VersionWords = {
  id: string;
  shown: boolean;
  headline: Headline;
  summary: string;
  facts: Fact[];
  recorded: string;
  /** What the button says. Without it there is none. */
  action: string | null;
  /** Instead of `Other version`. */
  label?: string;
};

/** `at 4:30 PM` or `"Winter concert"`, to say which edit is deleted. */
export function removalName({ lead, name }: Headline): string {
  if (name === null) return 'that was not applied';
  return lead === 'time' ? `at ${name}` : name;
}

export function VersionChoice(props: {
  version: VersionWords;
  busy: boolean;
  onChoose(id: string): void;
  /** For an edit that was not applied. */
  onDelete?(id: string): void;
}) {
  return (
    <article class={{ current: props.version.shown }}>
      <h3 class={{ good: props.version.shown }}>
        <Show
          when={props.version.shown}
          fallback={props.version.label ?? 'Other version'}
        >
          <Icon name='ok' /> Shown now
        </Show>
      </h3>
      <strong
        class={['hour', { text: props.version.headline.lead !== 'time' }]}
      >
        {props.version.headline.words}
      </strong>
      <div>
        {props.version.summary}
        <For each={props.version.facts}>
          {({ label, value }) => (
            <div class='facts'>
              <b>{label}:</b> {value}
            </div>
          )}
        </For>
      </div>
      <small>{props.version.recorded}</small>
      <Actions>
        <Show when={props.version.action}>
          {(action) => (
            <Button
              style={props.version.shown ? 'primary' : 'secondary'}
              busy={props.busy}
              label={props.version.label &&
                `${action()} ${props.version.headline.name ?? 'this version'}`}
              onPress={() => props.onChoose(props.version.id)}
            >
              {action()}
            </Button>
          )}
        </Show>
        <Show when={props.onDelete}>
          {(remove) => (
            <Button
              style='plain'
              label={`Delete edit ${removalName(props.version.headline)}`}
              busy={props.busy}
              onPress={() => remove()(props.version.id)}
            >
              Delete
            </Button>
          )}
        </Show>
      </Actions>
    </article>
  );
}
