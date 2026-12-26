import { For, Show } from 'solid-js';
import type { CollectionView, PersonRef } from '../../../src/admin/types.ts';
import { USERNAME } from '../../../src/admin/types.ts';
import { collectionNoun, firstName, listOf, plural } from '../client/format.ts';
import { exampleMember, handOverOf } from '../client/people.ts';
import { address } from '../client/routes.ts';
import { Confirmation } from '../components/Confirmation.tsx';
import { Field, Fields, Form, Select } from '../components/Form.tsx';
import { Heading, Section } from '../components/Heading.tsx';
import { Icon } from '../components/Icon.tsx';
import { Link } from '../components/Link.tsx';
import { Notice } from '../components/Notice.tsx';
import { Panel } from '../components/Panel.tsx';
import { Roster } from '../components/Roster.tsx';
import { Row } from '../components/Row.tsx';
import { AccessRows } from '../components/Sharing.tsx';
import { rosterOf } from './devices.tsx';
import { MemberCalendars, MemberDevices } from './member.tsx';
import {
  Ready,
  useApplication,
  useMyId,
  useResource,
  useTask,
} from './support.tsx';

const text = {
  title: 'People',
  add: 'Add a person',
  family: 'Family members',
  role: { admin: 'Admin', member: 'Member' },
  noDevices: 'No devices',
  see: 'What can a member see?',
  seeText: 'Only their devices and calendars appear when they sign in.',
  seeLink: (name: string) => `See ${name}'s view`,
  details: 'Member details',
  fullName: 'Full name',
  username: 'Username',
  usernameHint: 'No spaces, @, : or / signs. It cannot be changed later.',
  usernameWrong: 'Use a name without spaces, @, : or / signs.',
  password: 'Web password (optional)',
  passwordHint:
    'Only for someone who wants to sign in here. Apps use separate device passwords.',
  included: 'A calendar and address book are included',
  includedText:
    'Everyone starts with private events and contacts. You can share others with them later.',
  added: (name: string) => `${name} was added. Next, connect a device.`,
  remove: 'Remove person',
  saveName: 'Save name',
  savedName: 'Saved.',
  devices: 'Devices',
  addDevice: 'Add a device',
  noDevicesYet: 'No devices yet.',
  collections: 'Calendars and address books',
  webPassword: 'Web password',
  webPasswordText: (name: string, has: boolean) =>
    has
      ? `Set a new one if ${name} forgot it. This signs ${name} out of every browser. Devices stay connected.`
      : `${name} has none and cannot sign in here. Devices do not need one.`,
  newPassword: 'New web password',
  setPassword: 'Set web password',
  passwordSet: (name: string) =>
    `Saved. Tell ${name} the new password in person.`,
  removeTitle: (name: string) => `Remove ${name}?`,
  removeText: (name: string, own: string) =>
    `${name} will lose web access, and their devices will stop syncing.${
      own ? ` ${own} will be removed for good.` : ''
    } Calendars that belong to others stay.`,
  handOver: 'Shared with others',
  handOverText:
    'These are removed for everyone, unless you give them to someone else.',
  handOverLabel: (collection: CollectionView) =>
    `${collection.name} / also used by ${
      listOf(collection.shares.map(({ person }) => firstName(person.name)))
    }`,
  removeForAll: (collection: CollectionView) =>
    `Remove this ${collectionNoun(collection.contents)} for everyone`,
  giveTo: (name: string) => `Give to ${name}`,
  accept: (name: string) =>
    `I have checked the calendars and contacts of ${name}.`,
  removed: (name: string) => `${name} was removed.`,
};

const back = () => ({ to: address('people'), label: text.title });

export function UsernameField(props: { value?: string; own?: boolean }) {
  return (
    <Field
      label={text.username}
      name='username'
      value={props.value}
      hint={text.usernameHint}
      pattern={USERNAME}
      wrong={text.usernameWrong}
      autocomplete={props.own ? 'username' : 'off'}
    />
  );
}

export function People() {
  const people = useResource((call) => call('GET /people'));
  return (
    <Ready of={people}>
      {(data) => (
        <>
          <Heading title={text.title}>
            <Link to={address('addPerson')} style='primary' icon='add'>
              {text.add}
            </Link>
          </Heading>
          <Section title={text.family}>
            <For each={data()}>
              {(person) => (
                <Row
                  person={person.name}
                  title={
                    <Link to={address('person', person.id)} style='inline'>
                      {person.name}
                    </Link>
                  }
                  note={person.username}
                  value={text.role[person.role]}
                  end={person.devices
                    ? (
                      <Link
                        to={address('person', person.id)}
                        label={`${
                          plural(person.devices, 'device')
                        } of ${person.name}`}
                      >
                        {plural(person.devices, 'device')}
                        <Icon name='go' />
                      </Link>
                    )
                    : <small>{text.noDevices}</small>}
                />
              )}
            </For>
          </Section>
          <Show when={exampleMember(data())}>
            {(member) => (
              <Notice
                title={text.see}
                text={text.seeText}
                action={
                  <Link to={address('viewPerson', member().id)}>
                    {text.seeLink(firstName(member().name))}
                  </Link>
                }
              />
            )}
          </Show>
        </>
      )}
    </Ready>
  );
}

export function AddPerson() {
  const app = useApplication();
  const task = useTask();
  return (
    <>
      <Heading title={text.add} back={back()} />
      <Panel title={text.details}>
        <Form
          task={task.state()}
          submit={text.add}
          busy='Adding...'
          cancel={address('people')}
          onSubmit={(value) =>
            task.run(async () => {
              const made = await app.call('POST /people', {
                body: {
                  name: value('name'),
                  username: value('username'),
                  password: value('password') || null,
                },
              });
              app.announce(text.added(made.name));
              app.navigation.release();
              app.navigation.open(address('person', made.id));
            })}
        >
          <Fields>
            <Field label={text.fullName} name='name' />
            <UsernameField />
          </Fields>
          <Field
            label={text.password}
            name='password'
            type='password'
            autocomplete='new-password'
            hint={text.passwordHint}
            optional
          />
          <Notice title={text.included} text={text.includedText} />
        </Form>
      </Panel>
    </>
  );
}

export function PersonPage(props: { id: string }) {
  const app = useApplication();
  const person = useResource((call) =>
    call('GET /people/:person', { path: [props.id] })
  );
  const rename = useTask();
  const password = useTask();
  const me = useMyId();

  return (
    <Ready of={person}>
      {(data) => (
        <>
          <Heading title={data().name} back={back()}>
            <Show when={data().id !== me()}>
              <Link to={address('removePerson', props.id)} style='remove'>
                {text.remove}
              </Link>
            </Show>
          </Heading>
          <Panel title={`${text.role[data().role]} / ${data().username}`}>
            <Form
              task={rename.state()}
              submit={text.saveName}
              onSubmit={(value) =>
                rename.run(async () => {
                  const changed = await app.call('PATCH /people/:person', {
                    path: [props.id],
                    body: { name: value('name') },
                  });
                  person.accept(changed);
                  if (changed.id === me()) app.session.rename(changed.name);
                  return text.savedName;
                })}
            >
              <Field label={text.fullName} name='name' value={data().name} />
            </Form>
          </Panel>
          <Section
            title={text.devices}
            tool={
              <Link
                to={address('addDeviceFor', props.id)}
                style='secondary'
                icon='add'
              >
                {text.addDevice}
              </Link>
            }
          >
            <Show
              when={data().devices.length}
              fallback={<p>{text.noDevicesYet}</p>}
            >
              <Roster devices={rosterOf(data().devices, app)} />
            </Show>
          </Section>
          <Section title={text.collections}>
            <AccessRows
              rows={data().collections}
              sharing={({ id }) => address('calendar', id)}
            />
          </Section>
          <Show when={data().id !== me()}>
            <Panel title={text.webPassword}>
              <Form
                task={password.state()}
                submit={text.setPassword}
                style='secondary'
                clears
                onSubmit={(value) =>
                  password.run(async () => {
                    person.accept(
                      await app.call('PATCH /people/:person', {
                        path: [props.id],
                        body: { password: value('password') },
                      }),
                    );
                    return text.passwordSet(firstName(data().name));
                  })}
              >
                <p>
                  {text.webPasswordText(
                    firstName(data().name),
                    data().hasPassword,
                  )}
                </p>
                <Field
                  label={text.newPassword}
                  name='password'
                  type='password'
                  autocomplete='new-password'
                />
              </Form>
            </Panel>
          </Show>
        </>
      )}
    </Ready>
  );
}

export function RemovePersonPage(props: { id: string }) {
  const app = useApplication();
  const person = useResource((call) =>
    call('GET /people/:person', { path: [props.id] })
  );
  const people = useResource((call) => call('GET /people'));
  const task = useTask();

  function remove(name: string, form: HTMLFormElement): void {
    const values = new FormData(form).getAll('handOver').map(String);
    void task.run(async () => {
      await app.call('DELETE /people/:person', {
        path: [props.id],
        body: { handOver: handOverOf(values) },
      });
      app.announce(text.removed(name));
      app.navigation.release();
      app.navigation.open(address('people'));
    });
  }
  return (
    <Ready of={person}>
      {(data) => (
        <Ready of={people}>
          {(everyone) => {
            const others = (): PersonRef[] =>
              everyone().filter(({ id }) => id !== props.id);
            const shared = () =>
              data().owned.filter(({ shares }) => shares.length);
            const alone = () =>
              listOf(
                data().owned.filter(({ shares }) => !shares.length)
                  .map(({ name }) => name),
              );
            const first = () => firstName(data().name);
            return (
              <Confirmation
                title={text.removeTitle(data().name)}
                back={{ to: address('person', props.id), label: data().name }}
                text={text.removeText(first(), alone())}
                action={`Remove ${first()}`}
                accept={text.accept(first())}
                task={task.state()}
                onConfirm={(form) => remove(data().name, form)}
              >
                <Show when={shared().length}>
                  <h3>{text.handOver}</h3>
                  <p>{text.handOverText}</p>
                  <For each={shared()}>
                    {(collection) => (
                      <Select
                        label={text.handOverLabel(collection)}
                        name='handOver'
                        options={[
                          { value: '', text: text.removeForAll(collection) },
                          ...others().map(({ id, name }) => ({
                            value: `${collection.id} ${id}`,
                            text: text.giveTo(name),
                          })),
                        ]}
                      />
                    )}
                  </For>
                </Show>
              </Confirmation>
            );
          }}
        </Ready>
      )}
    </Ready>
  );
}

/** What this person sees when they sign in. */
export function ViewPerson(props: { id: string }) {
  const person = useResource((call) =>
    call('GET /people/:person', { path: [props.id] })
  );
  return (
    <Ready of={person}>
      {(data) => (
        <>
          <Heading
            title={`${firstName(data().name)}'s view`}
            back={{ to: address('person', props.id), label: data().name }}
          />
          <MemberDevices
            devices={data().devices}
            to={(id) => address('device', id)}
          />
          <MemberCalendars rows={data().collections} />
        </>
      )}
    </Ready>
  );
}
