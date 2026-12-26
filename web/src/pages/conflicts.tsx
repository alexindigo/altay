import { createSignal, For, Show } from 'solid-js';
import type {
  HistoryPage,
  ItemRef,
  ItemView,
  Version,
} from '../../../src/admin/types.ts';
import { contentsName, duration } from '../client/format.ts';
import { address } from '../client/routes.ts';
import {
  competing,
  differences,
  headlines,
  itemTitle,
  lengthOf,
  seenIds,
  summary,
  whyShown,
} from '../client/versions.ts';
import { ConfirmDialog } from '../components/Confirmation.tsx';
import { Outcome } from '../components/Form.tsx';
import { Heading, Section } from '../components/Heading.tsx';
import { Actions, Button, Link } from '../components/Link.tsx';
import { Empty, Notice } from '../components/Notice.tsx';
import { Disclosure, Panel } from '../components/Panel.tsx';
import { Row } from '../components/Row.tsx';
import {
  ItemHead,
  VersionChoice,
  type VersionWords,
} from '../components/Versions.tsx';
import {
  type Application,
  keepFocus,
  Ready,
  useApplication,
  useResource,
  useTask,
} from './support.tsx';

const text = {
  title: 'Conflicts and history',
  attention: 'Needs attention',
  versions: (count: number) =>
    count === 2 ? 'Two versions' : `${count} versions`,
  compare: 'Compare',
  review: 'Review',
  unreadable: 'Unreadable edit',
  unknown: 'Unknown calendar',
  setAside: 'Set aside',
  clear: 'No conflicts',
  clearText: 'There are no competing changes or unreadable edits to review.',
  recent: 'Recent history',
  noHistory: 'No event, task or contact has been changed yet.',
  history: 'History',
  more: 'Show more',
  one: 'One conflict',
  viewHistory: 'View history',
  made: (count: number) =>
    `${
      count === 2 ? 'Two edits' : `${count} edits`
    } were made before Home and Away could compare them.`,
  clocks: (difference: number) =>
    `The server clocks differ by ${duration(difference)}`,
  clocksText:
    'The later time may not be the later edit. Check before choosing.',
  other:
    'The versions also differ in something that cannot be shown here. Check them in your app.',
  choice:
    'Your choice replaces the whole entry for everyone on their next sync. The other version stays in history.',
  keep: (what: string) => `Keep ${what}`,
  restore: (what: string) => `Restore ${what}`,
  thisVersion: 'this version',
  recorded: (version: Version, when: string) =>
    `${
      version.recordedBy === 'home' ? 'Home' : 'Away'
    } recorded this at ${when}`,
  source: (version: Version, when: string) =>
    `${version.recordedBy === 'home' ? 'Home' : 'Away'} / ${when}`,
  chosen: (what: string) => `Saved. Everyone gets ${what} on their next sync.`,
  settled: 'This conflict is settled',
  settledText:
    'One version is shown to everyone. The others are in the history.',
  historyTitle: {
    events: 'Event history',
    tasks: 'Task history',
    contacts: 'Contact history',
  },
  saved: 'Saved versions',
  shownNow: 'Shown now',
  restoreShort: 'Restore',
  restoreTitle: (what: string) => `Restore ${what}?`,
  restoreText:
    'The whole entry is saved again for everyone as it was in this version. The current version stays in history.',
  removed:
    'Its calendar or address book was removed, so nothing can be restored into it.',
  deleted: 'Deleted',
  newCopy: 'Restore saves a new copy',
  newCopyText:
    'It replaces the whole entry for everyone. Home keeps older versions for at least 180 days after sync.',
  why: 'Why can a change appear to go back?',
  whyText:
    'If two people edit before their apps refresh, only one version appears. An edit wins over a deletion. The same invitation accepted twice can briefly appear twice, then settle to one.',
  notApplied: 'This change was not applied',
  notAppliedText:
    'Home could not read or check the edit. It kept a separate copy and left the calendar alone.',
  know: 'What we know',
  from: 'Received from the public server',
  fromText: 'It keeps phones in sync away from home.',
  check: 'Check the original app',
  checkText:
    'Ask the person who made the change to check the calendar and enter it again if needed. There is no readable version of this edit to restore.',
  checked: 'Mark as checked',
  checkedDone: 'The notice about the unreadable edit is gone.',
};

const back = () => ({ to: address('conflicts'), label: text.title });

function where(item: ItemRef, app: Application): string {
  return [item.collection.name, item.date && app.formats.eventDay(item.date)]
    .filter(Boolean).join(' / ');
}

export function Conflicts() {
  const app = useApplication();
  const conflicts = useResource((call) => call('GET /conflicts'));
  const when = (at: number) => app.formats.stamp(at, app.now());
  return (
    <Ready of={conflicts}>
      {(data) => (
        <>
          <Heading title={text.title} />
          <Show
            when={data().conflicts.length + data().unreadable.length}
            fallback={
              <Empty icon='ok' title={text.clear} text={text.clearText} />
            }
          >
            <Section title={text.attention}>
              <For each={data().conflicts}>
                {(item) => (
                  <Row
                    icon='conflicts'
                    title={itemTitle(item)}
                    note={where(item, app)}
                    value={text.versions(item.competing + 1)}
                    end={
                      <Link
                        to={address('conflict', item.id)}
                        label={`${text.compare} ${itemTitle(item)}`}
                      >
                        {text.compare}
                      </Link>
                    }
                  />
                )}
              </For>
              <For each={data().unreadable}>
                {(edit) => (
                  <Row
                    icon='warn'
                    title={text.unreadable}
                    note={`${edit.collection?.name ?? text.unknown} / ${
                      when(edit.receivedAt)
                    }`}
                    value={text.setAside}
                    end={
                      <Link
                        to={address('unreadable', edit.id)}
                        label={`${text.review} unreadable edit of ${
                          when(edit.receivedAt)
                        }`}
                      >
                        {text.review}
                      </Link>
                    }
                  />
                )}
              </For>
            </Section>
          </Show>
          <Recent first={data().recent} />
        </>
      )}
    </Ready>
  );
}

function Recent(props: { first: HistoryPage }) {
  const app = useApplication();
  const [later, setLater] = createSignal<HistoryPage[]>([]);
  const task = useTask();
  const pages = () => [props.first, ...later()];
  const next = () => pages()[pages().length - 1].next;
  function more(cursor: string): void {
    void task.run(async () => {
      const page = await app.call('GET /history', { query: { cursor } });
      setLater((before) => [...before, page]);
    });
  }
  return (
    <Section title={text.recent}>
      <For
        each={pages().flatMap(({ items }) => items)}
        fallback={<p>{text.noHistory}</p>}
      >
        {(item) => (
          <Row
            icon='clock'
            title={itemTitle(item)}
            note={item.collection.name}
            value={app.formats.day(item.changedAt, app.now())}
            end={
              <Link
                to={address('history', item.id)}
                label={`${text.history} of ${itemTitle(item)}`}
              >
                {text.history}
              </Link>
            }
          />
        )}
      </For>
      <Show when={next()}>
        {(cursor) => (
          <Actions>
            <Button busy={task.state().busy} onPress={() => more(cursor())}>
              {text.more}
            </Button>
            <Outcome
              done={null}
              problem={task.state().problem?.message ?? null}
            />
          </Actions>
        )}
      </Show>
    </Section>
  );
}

/** Everything that the cards of the comparison say. */
export function versionWords(
  versions: Version[],
  formats: Application['formats'],
  now: number,
): VersionWords[] {
  const heads = headlines(versions, formats);
  const distinct = new Set(heads).size === heads.length;
  const facts = differences(versions, formats);
  return versions.map((version, index) => {
    const shown = version.state === 'shown';
    const what = distinct ? heads[index] : text.thisVersion;
    return {
      id: version.id,
      shown,
      headline: heads[index],
      summary: summary(version.content),
      facts: facts[index],
      recorded: text.recorded(version, formats.moment(version.recordedAt, now)),
      action: shown ? text.keep(what) : text.restore(what),
    };
  });
}

function lengthIn({ content }: Version): string | null {
  return content && lengthOf(content);
}

function itemDate(item: ItemView, app: Application): string | null {
  return item.date && app.formats.eventDate(item.date);
}

/** Saving a version again. When something changed meanwhile, the page shows that first. */
function useRestore(id: string, accept: (item: ItemView) => void) {
  const app = useApplication();
  const task = useTask();
  async function restore(
    item: ItemView,
    version: string,
    what: string,
  ): Promise<boolean> {
    return await task.run(async () => {
      accept(
        await app.call('POST /items/:item/restore', {
          path: [id],
          body: { version, seen: seenIds(item) },
        }),
      );
      app.announce(text.chosen(what));
      keepFocus();
      return text.chosen(what);
    });
  }
  return { ...task, restore };
}

export function ConflictPage(props: { id: string }) {
  const app = useApplication();
  const item = useResource((call) =>
    call('GET /items/:item', { path: [props.id] })
  );
  const { state, restore } = useRestore(props.id, item.accept);
  return (
    <Ready of={item}>
      {(data) => {
        const versions = () => competing(data());
        const words = () => versionWords(versions(), app.formats, app.now());
        async function choose(id: string): Promise<void> {
          const chosen = words().find((version) => version.id === id);
          await restore(data(), id, chosen?.headline ?? text.thisVersion);
          if (state().problem?.code === 'changed') await item.load();
        }
        return (
          <>
            <Heading title={text.one} back={back()}>
              <Link to={address('history', props.id)}>{text.viewHistory}</Link>
            </Heading>
            <ItemHead item={data()} date={itemDate(data(), app)} />
            <Show
              when={versions().length}
              fallback={
                <Notice
                  tone='ok'
                  title={text.settled}
                  text={state().done ?? text.settledText}
                />
              }
            >
              <p>
                {text.made(versions().length)}{' '}
                {whyShown(versions(), words()[0]?.headline ?? '')}
              </p>
              <Show when={Math.abs(data().clockDifference ?? 0) > 60_000}>
                <Notice
                  tone='warn'
                  title={text.clocks(data().clockDifference ?? 0)}
                  text={text.clocksText}
                />
              </Show>
              <Show when={data().otherDifferences}>
                <Notice tone='warn' title={text.other} />
              </Show>
              <div class='versions'>
                <For each={words()}>
                  {(version) => (
                    <VersionChoice
                      version={version}
                      busy={state().busy}
                      onChoose={(id) => void choose(id)}
                    />
                  )}
                </For>
              </div>
              <p>{text.choice}</p>
              <Outcome done={null} problem={state().problem?.message ?? null} />
            </Show>
          </>
        );
      }}
    </Ready>
  );
}

export function History(props: { id: string }) {
  const app = useApplication();
  const item = useResource((call) =>
    call('GET /items/:item', { path: [props.id] })
  );
  const { state, restore, clear } = useRestore(props.id, item.accept);
  const [asking, setAsking] = createSignal<VersionWords | null>(null);
  return (
    <Ready of={item}>
      {(data) => {
        const words = () =>
          versionWords(data().versions, app.formats, app.now());
        async function confirmed(version: VersionWords): Promise<void> {
          const worked = await restore(data(), version.id, version.headline);
          if (worked) setAsking(null);
          else if (state().problem?.code === 'changed') await item.load();
        }
        return (
          <>
            <Heading
              title={text.historyTitle[data().collection.contents]}
              back={back()}
            />
            <ItemHead item={data()} date={itemDate(data(), app)} />
            <Show when={data().collection.removed}>
              <Notice title={text.removed} />
            </Show>
            <Section title={text.saved}>
              <For each={words()}>
                {(version, index) => (
                  <Row
                    icon='calendars'
                    title={[
                      version.headline,
                      data().versions[index()].content?.place,
                    ].filter(Boolean).join(' / ')}
                    value={lengthIn(data().versions[index()])}
                    note={
                      <>
                        {text.source(
                          data().versions[index()],
                          app.formats.stamp(
                            data().versions[index()].recordedAt,
                            app.now(),
                          ),
                        )}
                        <For each={version.facts}>
                          {({ label, value }) => (
                            <span class='facts'>
                              <br />
                              <b>{label}:</b> {value}
                            </span>
                          )}
                        </For>
                      </>
                    }
                    end={version.shown
                      ? <strong class='good'>{text.shownNow}</strong>
                      : data().collection.removed ||
                          !data().versions[index()].content
                      ? undefined
                      : (
                        <Button
                          label={`${text.restoreShort} ${version.headline}, ${version.recorded}`}
                          onPress={() => setAsking(version)}
                        >
                          {text.restoreShort}
                        </Button>
                      )}
                  />
                )}
              </For>
            </Section>
            <Outcome done={state().done} problem={null} />
            <Notice title={text.newCopy} text={text.newCopyText} />
            <Disclosure title={text.why}>
              <p>{text.whyText}</p>
            </Disclosure>
            <Show when={asking()}>
              {(version) => (
                <ConfirmDialog
                  title={text.restoreTitle(version().headline)}
                  text={text.restoreText}
                  action={text.restoreShort}
                  task={state()}
                  onConfirm={() => void confirmed(version())}
                  onClose={() => {
                    clear();
                    setAsking(null);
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

export function Unreadable(props: { id: string }) {
  const app = useApplication();
  const edit = useResource((call) =>
    call('GET /unreadable/:edit', { path: [props.id] })
  );
  const task = useTask();
  function checked(): void {
    void task.run(async () => {
      await app.call('POST /unreadable/:edit/checked', { path: [props.id] });
      app.announce(text.checkedDone);
      app.navigation.open(address('conflicts'));
    });
  }
  return (
    <Ready of={edit}>
      {(data) => (
        <>
          <Heading title={text.unreadable} back={back()} />
          <Notice
            tone='warn'
            title={text.notApplied}
            text={text.notAppliedText}
          />
          <Section title={text.know}>
            <Row
              icon='calendars'
              title={data().collection?.name ?? text.unknown}
              note={data().collection
                ? contentsName[data().collection!.contents]
                : undefined}
              value={app.formats.stamp(data().receivedAt, app.now())}
            />
            <Row
              icon='server'
              title={text.from}
              note={text.fromText}
              value={text.setAside}
            />
          </Section>
          <Panel title={text.check}>
            <p>{text.checkText}</p>
            <Actions>
              <Button busy={task.state().busy} onPress={checked}>
                {text.checked}
              </Button>
              <Outcome
                done={null}
                problem={task.state().problem?.message ?? null}
              />
            </Actions>
          </Panel>
        </>
      )}
    </Ready>
  );
}
