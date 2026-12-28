import { createSignal, For, Show } from 'solid-js';
import type {
  Deletion,
  HistoryPage,
  ItemRef,
  ItemView,
  Version,
} from '../../../src/admin/types.ts';
import { contentsName, duration, listOf, plural } from '../client/format.ts';
import { address } from '../client/routes.ts';
import type { TaskState } from '../client/task.ts';
import {
  competing,
  deletionOf,
  deletionWords,
  differences,
  headlines,
  itemTitle,
  lengthOf,
  refusedEdits,
  seenIds,
  shownVersion,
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
  removalName,
  VersionChoice,
  type VersionWords,
} from '../components/Versions.tsx';
import {
  type Application,
  keepFocus,
  Ready,
  useApplication,
  useGo,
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
  clearText: 'There are no edits to review.',
  refused: 'Edit not applied',
  viewEdit: 'View edit',
  rule: [
    'Altay deletes unchosen versions after ',
    '. This cannot be undone. Unreadable edits stay separate.',
  ],
  otherVersion: 'Other version',
  dropped: (device: string) =>
    `${device} had not seen a newer change. It dropped the edit without a word, but Altay kept it.`,
  someApp: 'An app',
  now: 'Now',
  noItem: (noun: string) => `There is no such ${noun} now`,
  restoreReplaces: (noun: string, shown: string | null) =>
    `Restore replaces the whole ${noun} for everyone. It's fine to do nothing: ${
      shown ?? 'the version shown now'
    } stays.`,
  restoreBrings: (noun: string) =>
    `Restore brings the whole ${noun} back for everyone. It's fine to do nothing. The ${noun} stays deleted.`,
  unlessRestored: (date: string) =>
    `If you don't restore the edit, Altay will permanently delete it on ${date}.`,
  remove: 'Delete',
  removeTitle: (what: string) => `Delete the edit ${what}?`,
  removeText: (noun: string) =>
    `This edit is then gone for good. The ${noun} stays as it is.`,
  removeDone: 'The edit was deleted.',
  restoredPage: 'Edit restored',
  restored: 'The edit was restored',
  viewItem: (noun: string) => `View ${noun}`,
  noneRefused: 'There is no such edit any more',
  noneRefusedText: 'It was restored, saved again, or deleted after its time.',
  unlessChosen: (shown: string | null, others: string) =>
    `If you do nothing, ${
      shown ?? 'the version shown now'
    } stays. Altay will permanently delete ${others}.`,
  wasDeleted: (noun: string, when: string) =>
    `This ${noun} was deleted ${when}.`,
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
  choice: (noun: string) =>
    `Your choice replaces the whole ${noun} for everyone on their next sync.`,
  keep: (what: string) => `Keep ${what}`,
  restore: (what: string) => `Restore ${what}`,
  thisVersion: 'this version',
  theOther: 'the other version',
  recorded: (version: Version, when: string) =>
    `${
      version.recordedBy === 'home' ? 'Home' : 'Away'
    } recorded this at ${when}`,
  source: (version: Version, when: string) =>
    `${version.recordedBy === 'home' ? 'Home' : 'Away'} / ${when}`,
  chosen: (what: string) => `Everyone gets ${what} on their next sync.`,
  saved: 'Saved.',
  settledPage: 'Conflict settled',
  settled: 'This conflict is settled',
  settledText:
    'One version is shown to everyone. The others are in the history.',
  historyTitle: {
    event: 'Event history',
    task: 'Task history',
    note: 'Note history',
    contact: 'Contact history',
  },
  savedVersions: 'Saved versions',
  shownNow: 'Shown now',
  restoreShort: 'Restore',
  restoreTitle: (what: string) => `Restore ${what}?`,
  restoreText: (noun: string) =>
    `The whole ${noun} is saved again for everyone as it was in this version.`,
  removed:
    'Its calendar or address book was removed, so nothing can be restored into it.',
  deleted: 'Deleted',
  newCopy: 'Restore saves a new copy',
  newCopyText: (noun: string, gone: boolean, dated: boolean) =>
    `${
      gone
        ? `It brings the whole ${noun} back for everyone.`
        : `It replaces the whole ${noun} for everyone.`
    } ${
      dated
        ? 'After the dates shown, deleted versions cannot be restored.'
        : 'Home keeps past versions for at least 180 days after sync.'
    }`,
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
  const settings = useResource((call) => call('GET /settings'));
  const when = (at: number) => app.formats.stamp(at, app.now());
  return (
    <Ready of={conflicts}>
      {(data) => (
        <>
          <Heading title={text.title} />
          <Show
            when={data().conflicts.length + data().refused.length +
              data().unreadable.length}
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
                    value={
                      <Deadline
                        label={text.versions(item.competing + 1)}
                        of={item}
                      />
                    }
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
              <For each={data().refused}>
                {({ item, device, person, time, deletedAt }) => (
                  <Row
                    icon='phone'
                    title={itemTitle(item)}
                    note={[
                      item.collection.name,
                      device?.name ?? person?.name,
                    ].filter(Boolean).join(' / ')}
                    value={
                      <Deadline
                        label={text.refused}
                        of={{ deletedAt, waitsFor: null }}
                      />
                    }
                    end={
                      <Link
                        to={address('refused', item.id)}
                        label={[
                          text.viewEdit,
                          'of',
                          itemTitle(item),
                          time && app.formats.eventTime(time),
                        ].filter(Boolean).join(' ')}
                      >
                        {text.viewEdit}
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
              <Show when={settings.data()}>
                {(set) => (
                  <small>
                    {text.rule[0]}
                    <Link to={address('conflictSettings')} style='inline'>
                      {plural(set().conflictDays, 'day')}
                    </Link>
                    {text.rule[1]}
                  </small>
                )}
              </Show>
            </Section>
          </Show>
          <Recent first={data().recent} />
        </>
      )}
    </Ready>
  );
}

/** What it is, and the day on which it is deleted for good, or what has to happen first. */
function Deadline(props: { label: string; of: Deletion }) {
  const { formats } = useApplication();
  return (
    <>
      <strong>{props.label}</strong>
      <small>{deletionWords(props.of, formats)}</small>
    </>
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
  const facts = differences(versions, formats);
  return versions.map((version, index) => {
    const shown = version.state === 'shown';
    const what = heads[index].name ?? text.thisVersion;
    return {
      id: version.id,
      shown,
      headline: heads[index],
      summary: summary(version.content, heads[index]),
      facts: facts[index],
      recorded: text.recorded(version, formats.moment(version.recordedAt, now)),
      action: shown ? text.keep(what) : text.restore(what),
    };
  });
}

/** When each version that is not chosen is deleted. */
function lossWords(
  versions: Version[],
  words: VersionWords[],
  formats: Application['formats'],
): string {
  const others = versions.flatMap((version, index) =>
    version.state === 'competing'
      ? [
        deletionOf(
          words[index].headline.name ?? text.theOther,
          version,
          formats,
        ),
      ]
      : []
  );
  return text.unlessChosen(words[0]?.headline.name ?? null, listOf(others));
}

/** `Mara Vale / Mara's iPhone / Today, 10:40 AM`, or the server when nobody is known. */
function creditWords(
  version: Version,
  formats: Application['formats'],
  now: number,
): string {
  const when = formats.stamp(version.recordedAt, now);
  if (version.state !== 'refused' || !(version.person || version.device)) {
    return text.source(version, when);
  }
  return [version.person?.name, version.device?.name, when].filter(Boolean)
    .join(' / ');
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
          await restore(data(), id, chosen?.headline.name ?? text.thisVersion);
          if (state().problem?.code === 'changed') await item.load();
        }
        return (
          <>
            {/* Two headings, so that the new one gets the focus and names the window. */}
            <Show
              when={versions().length}
              fallback={
                <Heading title={text.settledPage} back={back()}>
                  <Link to={address('history', props.id)}>
                    {text.viewHistory}
                  </Link>
                </Heading>
              }
            >
              <Heading title={text.one} back={back()}>
                <Link to={address('history', props.id)}>
                  {text.viewHistory}
                </Link>
              </Heading>
            </Show>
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
                {text.made(versions().length)} {whyShown(
                  versions(),
                  words()[0]?.headline.name ?? text.thisVersion,
                )}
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
              <p>{text.choice(data().kind)}</p>
              <small>{lossWords(versions(), words(), app.formats)}</small>
              <Outcome done={null} problem={state().problem?.message ?? null} />
            </Show>
          </>
        );
      }}
    </Ready>
  );
}

/** An edit that an app made on an old copy: what is there now, and what it wanted. */
export function RefusedPage(props: { id: string }) {
  const app = useApplication();
  const go = useGo();
  const item = useResource((call) =>
    call('GET /items/:item', { path: [props.id] })
  );
  const { state, restore, clear } = useRestore(props.id, item.accept);
  const [asking, setAsking] = createSignal<VersionWords | null>(null);
  const removal = useTask();
  const [deleting, setDeleting] = createSignal<VersionWords | null>(null);

  async function remove(version: string): Promise<void> {
    const others = refusedEdits(item.data()!).length > 1;
    const worked = await removal.run(async () => {
      await app.call('DELETE /items/:item/refused/:version', {
        path: [props.id, version],
      });
      if (others) await item.load();
    });
    if (!worked) return;
    setDeleting(null);
    app.announce(text.removeDone);
    if (others) keepFocus();
    else go(address('conflicts'));
  }

  return (
    <Ready of={item}>
      {(data) => {
        const refused = () => refusedEdits(data());
        const shown = () => {
          const version = shownVersion(data());
          return version?.content ? version : null;
        };
        const words = (): VersionWords[] => {
          const present = shown();
          const versions = [...present ? [present] : [], ...refused()];
          return versionWords(versions, app.formats, app.now()).map(
            (version, index) => ({
              ...version,
              recorded: creditWords(versions[index], app.formats, app.now()),
              action: version.shown || data().collection.removed
                ? null
                : text.restoreShort,
              label: version.shown ? undefined : text.refused,
            }),
          );
        };
        const device = () => {
          const first = refused()[0];
          return first?.state === 'refused' ? first.device?.name : undefined;
        };
        const deletion = () => {
          const times = refused().flatMap((one) =>
            one.state === 'refused' ? [one.deletedAt] : []
          );
          return app.formats.fullDate(Math.min(...times));
        };
        async function confirmed(version: VersionWords): Promise<void> {
          const worked = await restore(
            data(),
            version.id,
            version.headline.name ?? text.thisVersion,
          );
          if (worked) setAsking(null);
          else if (state().problem?.code === 'changed') await item.load();
        }
        return (
          <>
            {/* Two headings, so that the new one gets the focus and names the window. */}
            <Show
              when={state().done}
              fallback={
                <Heading title={text.refused} back={back()}>
                  <Link to={address('history', props.id)}>
                    {text.viewHistory}
                  </Link>
                </Heading>
              }
            >
              <Heading title={text.restoredPage} back={back()} />
            </Show>
            <ItemHead item={data()} date={itemDate(data(), app)} />
            <Show when={state().done}>
              {(done) => (
                <Notice
                  tone='ok'
                  title={text.restored}
                  text={done()}
                  action={
                    <Link to={address('history', props.id)}>
                      {text.viewItem(data().kind)}
                    </Link>
                  }
                />
              )}
            </Show>
            <Show
              when={refused().length}
              fallback={
                <Show when={!state().done}>
                  <Notice
                    tone='ok'
                    title={text.noneRefused}
                    text={text.noneRefusedText}
                  />
                </Show>
              }
            >
              <p>{text.dropped(device() ?? text.someApp)}</p>
              <div class='versions'>
                <Show when={!shown()}>
                  <article>
                    <h3>{text.now}</h3>
                    <strong class='hour'>{text.deleted}</strong>
                    <span>{text.noItem(data().kind)}</span>
                    <small>
                      {app.formats.stamp(
                        deletedAt(data()) ?? data().changedAt,
                        app.now(),
                      )}
                    </small>
                  </article>
                </Show>
                <For each={words()} keyed={(version) => version.id}>
                  {(version) => (
                    <VersionChoice
                      version={version()}
                      busy={state().busy}
                      onChoose={() => setAsking(version())}
                      onDelete={version().shown
                        ? undefined
                        : () => setDeleting(version())}
                    />
                  )}
                </For>
              </div>
              <p>
                {shown()
                  ? text.restoreReplaces(data().kind, words()[0].headline.name)
                  : text.restoreBrings(data().kind)}
              </p>
              <small>{text.unlessRestored(deletion())}</small>
            </Show>
            <Show when={deleting()}>
              {(version) => (
                <ConfirmDialog
                  title={text.removeTitle(removalName(version().headline))}
                  text={text.removeText(data().kind)}
                  action={text.remove}
                  danger
                  task={removal.state()}
                  onConfirm={() => void remove(version().id)}
                  onClose={() => {
                    removal.clear();
                    setDeleting(null);
                  }}
                />
              )}
            </Show>
            <RestoreDialog
              asking={asking()}
              noun={data().kind}
              state={state()}
              onConfirm={(version) => void confirmed(version)}
              onClose={() => {
                clear();
                setAsking(null);
              }}
            />
          </>
        );
      }}
    </Ready>
  );
}

/** When the item was deleted, if that is how it is now. */
function deletedAt(item: ItemView): number | null {
  const shown = shownVersion(item);
  return shown && !shown.content ? shown.recordedAt : null;
}

function RestoreDialog(props: {
  asking: VersionWords | null;
  noun: string;
  state: TaskState;
  onConfirm(version: VersionWords): void;
  onClose(): void;
}) {
  return (
    <Show when={props.asking}>
      {(version) => (
        <ConfirmDialog
          title={text.restoreTitle(version().headline.name ?? text.thisVersion)}
          text={text.restoreText(props.noun)}
          action={text.restoreShort}
          task={props.state}
          onConfirm={() => props.onConfirm(version())}
          onClose={props.onClose}
        />
      )}
    </Show>
  );
}

/** One line of the history. `fixed`: nothing can be restored. */
function SavedVersion(props: {
  version: Version;
  words: VersionWords;
  fixed: boolean;
  onRestore(): void;
}) {
  const { formats, now } = useApplication();
  const { version, words } = props;
  const { content } = version;
  const credit = creditWords(version, formats, now());
  return (
    <Row
      icon='calendars'
      title={[
        words.headline.words,
        words.headline.lead !== 'time' && words.headline.when,
        words.headline.lead !== 'place' && content?.place,
        content && lengthOf(content),
      ].filter(Boolean).join(' / ')}
      note={
        <>
          {credit}
          <For each={words.facts}>
            {({ label, value }) => (
              <span class='facts'>
                <br />
                <b>{label}:</b> {value}
              </span>
            )}
          </For>
        </>
      }
      value={'deletedAt' in version
        ? (
          <Deadline
            label={version.state === 'refused'
              ? text.refused
              : text.otherVersion}
            of={version.state === 'refused'
              ? { deletedAt: version.deletedAt, waitsFor: null }
              : version}
          />
        )
        : undefined}
      end={words.shown
        ? <strong class='good'>{text.shownNow}</strong>
        : props.fixed
        ? undefined
        : (
          <Button
            label={`${text.restoreShort} ${words.headline.words}, ${credit}`}
            onPress={props.onRestore}
          >
            {text.restoreShort}
          </Button>
        )}
    />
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
        // A deletion is a sentence above the list, not a row that could be restored.
        const versions = () => data().versions.filter(({ content }) => content);
        const words = () => versionWords(versions(), app.formats, app.now());
        async function confirmed(version: VersionWords): Promise<void> {
          const worked = await restore(
            data(),
            version.id,
            version.headline.name ?? text.thisVersion,
          );
          if (worked) setAsking(null);
          else if (state().problem?.code === 'changed') await item.load();
        }
        return (
          <>
            <Heading
              title={text.historyTitle[data().kind]}
              back={back()}
            />
            <ItemHead item={data()} date={itemDate(data(), app)} />
            <Show when={data().collection.removed}>
              <Notice title={text.removed} />
            </Show>
            <Show when={deletedAt(data())}>
              {(at) => (
                <p>
                  {text.wasDeleted(
                    data().kind,
                    app.formats.past(at(), app.now()),
                  )}
                </p>
              )}
            </Show>
            <Section title={text.savedVersions}>
              <For each={words()}>
                {(words, index) => (
                  <SavedVersion
                    version={versions()[index()]}
                    words={words}
                    fixed={data().collection.removed}
                    onRestore={() => setAsking(words)}
                  />
                )}
              </For>
            </Section>
            <Outcome
              done={state().done && `${text.saved} ${state().done}`}
              problem={null}
            />
            <Notice
              title={text.newCopy}
              text={text.newCopyText(
                data().kind,
                deletedAt(data()) !== null,
                data().versions.some((version) =>
                  'deletedAt' in version && version.deletedAt !== null
                ),
              )}
            />
            <Disclosure title={text.why}>
              <p>{text.whyText}</p>
            </Disclosure>
            <RestoreDialog
              asking={asking()}
              noun={data().kind}
              state={state()}
              onConfirm={(version) => void confirmed(version)}
              onClose={() => {
                clear();
                setAsking(null);
              }}
            />
          </>
        );
      }}
    </Ready>
  );
}

export function Unreadable(props: { id: string }) {
  const app = useApplication();
  const go = useGo();
  const edit = useResource((call) =>
    call('GET /unreadable/:edit', { path: [props.id] })
  );
  const task = useTask();
  function checked(): void {
    void task.run(async () => {
      await app.call('POST /unreadable/:edit/checked', { path: [props.id] });
      app.announce(text.checkedDone);
      go(address('conflicts'));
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
                ? contentsName(data().collection!.contents)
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
