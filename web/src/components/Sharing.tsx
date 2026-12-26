// Calendars and address books: what they look like, and who may use them.
import { For } from 'solid-js';
import type {
  AccessRow,
  CollectionView,
  Contents,
  PersonRef,
} from '../../../src/admin/types.ts';
import { accessWords, capital } from '../client/access.ts';
import { colorChoices } from '../client/colors.ts';
import { contentsName } from '../client/format.ts';
import type { TaskState } from '../client/task.ts';
import { Field, Fields, Form, RadioGroup, Select } from './Form.tsx';
import type { IconName } from './Icon.tsx';
import { Button, Link } from './Link.tsx';
import { Named, Row } from './Row.tsx';

export const contentsIcon: Record<Contents, IconName> = {
  events: 'calendars',
  tasks: 'tasks',
  contacts: 'book',
};

/** What one person or one device may use. */
export function AccessRows(props: {
  rows: AccessRow[];
  /** Where its sharing is managed, for someone who may. */
  sharing?(row: AccessRow): string;
}) {
  return (
    <For each={props.rows}>
      {(row) => (
        <Row
          icon={contentsIcon[row.contents]}
          title={<Named color={row.color} name={row.name} />}
          note={contentsName[row.contents]}
          value={capital(accessWords(row.access))}
          end={props.sharing && (
            <Link to={props.sharing(row)} label={`Sharing of ${row.name}`}>
              Sharing
            </Link>
          )}
        />
      )}
    </For>
  );
}

export function CollectionFields(props: {
  name?: string;
  color?: string | null;
}) {
  const choices = () => colorChoices(props.color ?? null);
  return (
    <Fields>
      <Field label='Name' name='name' value={props.name} />
      <Select
        label='Color'
        name='color'
        value={props.color?.toLowerCase() ?? choices()[0].value}
        options={choices().map(({ name, value }) => ({ value, text: name }))}
      />
    </Fields>
  );
}

export function AccessList(props: {
  collection: CollectionView;
  onStop(person: PersonRef): void;
}) {
  return (
    <>
      <Row
        person={props.collection.owner.name}
        title={props.collection.owner.name}
        note={props.collection.owner.username}
        value='Owner'
      />
      <For each={props.collection.shares}>
        {({ person, access }) => (
          <Row
            person={person.name}
            title={person.name}
            note={person.username}
            value={capital(accessWords(access))}
            end={
              <Button
                label={`Stop sharing with ${person.name}`}
                onPress={() => props.onStop(person)}
              >
                Stop sharing
              </Button>
            }
          />
        )}
      </For>
    </>
  );
}

export function ShareForm(props: {
  people: PersonRef[];
  contents: Contents;
  task: TaskState;
  onShare(person: string, access: 'read' | 'write'): void;
}) {
  return (
    <Form
      task={props.task}
      submit='Share'
      busy='Sharing...'
      onSubmit={(value, form) => {
        const access = new FormData(form).get('access');
        props.onShare(value('person'), access === 'write' ? 'write' : 'read');
      }}
    >
      <Fields>
        <Select
          label='Family member'
          name='person'
          options={props.people.map(({ id, name }) => ({
            value: id,
            text: name,
          }))}
        />
        <RadioGroup
          legend='Access'
          name='access'
          options={[
            { value: 'read', text: `View ${props.contents}` },
            { value: 'write', text: `View and change ${props.contents}` },
          ]}
        />
      </Fields>
    </Form>
  );
}
