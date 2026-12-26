import { createSignal, For, Show } from 'solid-js';
import type {
  Collection,
  CollectionView,
  PersonRef,
} from '../../../src/admin/types.ts';
import { accessWords, losers } from '../client/access.ts';
import {
  collectionNoun,
  contentsName,
  firstName,
  plural,
} from '../client/format.ts';
import { address } from '../client/routes.ts';
import { Confirmation, ConfirmDialog } from '../components/Confirmation.tsx';
import { Form, Outcome, RadioGroup, Select } from '../components/Form.tsx';
import { Heading, Section } from '../components/Heading.tsx';
import { Actions, Button, Link } from '../components/Link.tsx';
import { Disclosure, Panel } from '../components/Panel.tsx';
import { Named, Row } from '../components/Row.tsx';
import {
  AccessList,
  CollectionFields,
  contentsIcon,
  ShareForm,
} from '../components/Sharing.tsx';
import {
  keepFocus,
  Ready,
  Retry,
  useApplication,
  useResource,
  useTask,
} from './support.tsx';

const text = {
  title: 'Calendars and address books',
  calendars: 'Calendars',
  books: 'Address books',
  newCalendar: 'New calendar',
  newBook: 'New address book',
  manage: 'Manage',
  noCalendars: 'There is no calendar.',
  noBooks: 'There is no address book.',
  just: (name: string) => `Just ${name}`,
  private: 'Private',
  details: 'Details',
  owner: 'Owner',
  what: 'What belongs here?',
  whatText:
    'Keep events and tasks in separate calendars so your apps know which to show.',
  created: (name: string) => `${name} was created. Only its owner has access.`,
  save: 'Save changes',
  saved: 'Saved for everyone who uses it.',
  who: 'Who has access',
  share: 'Share with family',
  shareAll: 'Everyone in the family has access already.',
  shared: (name: string, access: 'read' | 'write') =>
    `${name} ${
      accessWords(access)
    } it on all their devices after the next sync.`,
  stopTitle: (name: string) => `Stop sharing with ${name}?`,
  stopText: (name: string, noun: string) =>
    `${name} will lose access to this ${noun} on all their devices.`,
  stop: 'Stop sharing',
  stopped: (name: string) => `${name} has no access any more.`,
  key: 'Replace the encryption key',
  keyText:
    'Protect future changes with a new key. Older copies can still be read with the old key. Everyone keeps their current access.',
  keyAction: 'Replace key',
  keyDone:
    'The key was replaced. Every device gets it before anything new is protected with it.',
  remove: (noun: string) => `Remove ${noun}`,
  removeTitle: (name: string) => `Remove ${name}?`,
  removeText: (noun: string, people: string) =>
    `This removes the ${noun} for ${people}. Apps will drop it on refresh. Later changes from a device go into history at home. Creating another ${noun} with the same name will not bring it back.`,
  removeAccept: 'I understand this affects everyone who uses it.',
  removed: (name: string) => `${name} was removed.`,
};

const back = () => ({ to: address('calendars'), label: text.title });

function CollectionRow(props: { collection: Collection }) {
  const book = () => props.collection.contents === 'contacts';
  const owner = () => props.collection.owner.name;
  return (
    <Row
      icon={contentsIcon[props.collection.contents]}
      title={
        <Named color={props.collection.color} name={props.collection.name} />
      }
      note={book()
        ? owner()
        : `${contentsName[props.collection.contents]} / ${owner()}`}
      value={props.collection.people > 1
        ? plural(props.collection.people, 'person', 'people')
        : book()
        ? text.private
        : text.just(firstName(owner()))}
      end={
        <Link
          to={address('calendar', props.collection.id)}
          label={`${text.manage} ${props.collection.name}`}
        >
          {text.manage}
        </Link>
      }
    />
  );
}

export function Calendars() {
  const collections = useResource((call) => call('GET /collections'));
  return (
    <Ready of={collections}>
      {(data) => {
        const books = () =>
          data().filter(({ contents }) => contents === 'contacts');
        const calendars = () =>
          data().filter(({ contents }) => contents !== 'contacts');
        return (
          <>
            <Heading title={text.title} />
            <Section
              title={text.calendars}
              tool={
                <Link
                  to={address('createCalendar')}
                  style='primary'
                  icon='add'
                >
                  {text.newCalendar}
                </Link>
              }
            >
              <For each={calendars()} fallback={<p>{text.noCalendars}</p>}>
                {(collection) => <CollectionRow collection={collection} />}
              </For>
            </Section>
            <Section
              title={text.books}
              tool={
                <Link to={address('createBook')} style='secondary' icon='add'>
                  {text.newBook}
                </Link>
              }
            >
              <For each={books()} fallback={<p>{text.noBooks}</p>}>
                {(collection) => <CollectionRow collection={collection} />}
              </For>
            </Section>
          </>
        );
      }}
    </Ready>
  );
}

export function CreateCollection(props: { book: boolean }) {
  const app = useApplication();
  const people = useResource((call) => call('GET /people'));
  const task = useTask();
  const noun = () => collectionNoun(props.book ? 'contacts' : 'events');
  return (
    <Ready of={people}>
      {(everyone) => (
        <>
          <Heading
            title={props.book ? text.newBook : text.newCalendar}
            back={back()}
          />
          <Panel title={text.details}>
            <Form
              task={task.state()}
              submit={`Create ${noun()}`}
              busy='Creating...'
              cancel={address('calendars')}
              onSubmit={(value) =>
                task.run(async () => {
                  const made = await app.call('POST /collections', {
                    body: {
                      name: value('name'),
                      color: value('color'),
                      owner: value('owner'),
                      contents: props.book
                        ? 'contacts'
                        : value('contents') === 'tasks'
                        ? 'tasks'
                        : 'events',
                    },
                  });
                  app.announce(text.created(made.name));
                  app.navigation.release();
                  app.navigation.open(address('calendar', made.id));
                })}
            >
              <CollectionFields color={props.book ? '#b96b16' : null} />
              <Select
                label={text.owner}
                name='owner'
                options={everyone().map(({ id, name }) => ({
                  value: id,
                  text: name,
                }))}
              />
              <Show when={!props.book}>
                <RadioGroup
                  legend={text.what}
                  name='contents'
                  options={[
                    { value: 'events', text: contentsName.events },
                    { value: 'tasks', text: contentsName.tasks },
                  ]}
                />
                <small>{text.whatText}</small>
              </Show>
            </Form>
          </Panel>
        </>
      )}
    </Ready>
  );
}

export function CollectionPage(props: { id: string }) {
  const app = useApplication();
  const collection = useResource((call) =>
    call('GET /collections/:id', { path: [props.id] })
  );
  const people = useResource((call) => call('GET /people'));
  const details = useTask();
  const share = useTask();
  const stop = useTask();
  const key = useTask();
  const [stopping, setStopping] = createSignal<PersonRef | null>(null);

  function withoutAccess(view: CollectionView): PersonRef[] {
    const have = new Set([
      view.owner.id,
      ...view.shares.map(({ person }) => person.id),
    ]);
    return (people.data() ?? []).filter(({ id }) => !have.has(id));
  }

  async function stopSharing(person: PersonRef): Promise<void> {
    const worked = await stop.run(async () => {
      collection.accept(
        await app.call('DELETE /collections/:id/shares/:person', {
          path: [props.id, person.id],
        }),
      );
    });
    if (!worked) return;
    setStopping(null);
    app.announce(text.stopped(person.name));
    keepFocus();
  }

  return (
    <Ready of={collection}>
      {(data) => {
        const noun = () => collectionNoun(data().contents);
        return (
          <>
            <Heading
              title={<Named color={data().color} name={data().name} />}
              back={back()}
            >
              <Link to={address('removeCalendar', props.id)} style='remove'>
                {text.remove(noun())}
              </Link>
            </Heading>
            <Panel title={contentsName[data().contents]}>
              <Form
                task={details.state()}
                submit={text.save}
                onSubmit={(value) =>
                  details.run(async () => {
                    collection.accept(
                      await app.call('PATCH /collections/:id', {
                        path: [props.id],
                        body: { name: value('name'), color: value('color') },
                      }),
                    );
                    return text.saved;
                  })}
              >
                <CollectionFields name={data().name} color={data().color} />
              </Form>
            </Panel>
            <Section title={text.who}>
              <AccessList collection={data()} onStop={setStopping} />
            </Section>
            <Panel title={text.share}>
              <Show
                when={people.data()}
                fallback={
                  <Show when={people.problem()}>
                    {(problem) => (
                      <Actions>
                        <Retry of={people} />
                        <Outcome done={null} problem={problem().message} />
                      </Actions>
                    )}
                  </Show>
                }
              >
                <Show
                  when={withoutAccess(data()).length}
                  fallback={
                    <>
                      <p>{text.shareAll}</p>
                      <Outcome done={share.state().done} problem={null} />
                    </>
                  }
                >
                  <ShareForm
                    people={withoutAccess(data())}
                    contents={data().contents}
                    task={share.state()}
                    onShare={(id, access) =>
                      void share.run(async () => {
                        const person = withoutAccess(data())
                          .find((one) => one.id === id);
                        collection.accept(
                          await app.call(
                            'PUT /collections/:id/shares/:person',
                            {
                              path: [props.id, id],
                              body: { access },
                            },
                          ),
                        );
                        return text.shared(
                          firstName(person?.name ?? ''),
                          access,
                        );
                      })}
                  />
                </Show>
              </Show>
            </Panel>
            <Disclosure title={text.key}>
              <p>{text.keyText}</p>
              <Actions>
                <Button
                  busy={key.state().busy}
                  onPress={() =>
                    void key.run(async () => {
                      await app.call('POST /collections/:id/key', {
                        path: [props.id],
                      });
                      return text.keyDone;
                    })}
                >
                  {text.keyAction}
                </Button>
                <Outcome
                  done={key.state().done}
                  problem={key.state().problem?.message ?? null}
                />
              </Actions>
            </Disclosure>
            <Show when={stopping()}>
              {(person) => (
                <ConfirmDialog
                  title={text.stopTitle(person().name)}
                  text={text.stopText(firstName(person().name), noun())}
                  action={text.stop}
                  danger
                  task={stop.state()}
                  onConfirm={() => void stopSharing(person())}
                  onClose={() => {
                    stop.clear();
                    setStopping(null);
                  }}
                />
              )}
            </Show>
          </>
        );
      }}
    </Ready>
  );
}

export function RemoveCollection(props: { id: string }) {
  const app = useApplication();
  const collection = useResource((call) =>
    call('GET /collections/:id', { path: [props.id] })
  );
  const task = useTask();
  function remove(name: string): void {
    void task.run(async () => {
      await app.call('DELETE /collections/:id', { path: [props.id] });
      app.announce(text.removed(name));
      app.navigation.release();
      app.navigation.open(address('calendars'));
    });
  }
  return (
    <Ready of={collection}>
      {(data) => {
        const noun = () => collectionNoun(data().contents);
        return (
          <Confirmation
            title={text.removeTitle(data().name)}
            back={{ to: address('calendar', props.id), label: data().name }}
            text={text.removeText(noun(), losers(data()))}
            action={text.remove(noun())}
            accept={text.removeAccept}
            task={task.state()}
            onConfirm={() => remove(data().name)}
          />
        );
      }}
    </Ready>
  );
}
