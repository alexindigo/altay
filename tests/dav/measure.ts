// Measures the large requests of apps, against a server in a process of its own. No test: nothing here fails for being slow.
//
//   deno run -A tests/dav/measure.ts make <folder> <events>      a Home and a Facade with the same calendar
//   deno run -A tests/dav/measure.ts run <folder> [repeats]      times in milliseconds
//   deno run -A tests/dav/measure.ts answers <folder> <file>     whole answers, to compare two versions of Altay
//
// `run` and `answers` work on a copy, so that the folder can be used again. "Cold" is the first request
// after the login of a new process, "warm" the median of the others.
import { content } from '#altay/content/content.ts';
import { createDav } from '#altay/dav/app.ts';
import { applyDraft, Draft } from '#altay/store/draft.ts';
import { collectionKeys } from '#altay/crypto/keys.ts';
import { sealingKey } from '#altay/store/place.ts';
import { Store } from '#altay/store/store.ts';
import { StoreVault } from '#altay/store/vault.ts';
import {
  addToHome,
  etagOf,
  giveDevice,
  newEntry,
  newPhone,
  open,
  QUICK_LOGINS,
  send,
  TestNode,
  USER,
} from '../store/setup.ts';
import { basic } from './samples.ts';

type Role = 'home' | 'facade';
type Made = { password: string; names: string[] };

const ROLES: Role[] = ['home', 'facade'];
const PATH = 'large';
const URL_PATH = `/dav/calendars/${encodeURIComponent(USER)}/${PATH}/`;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 26, 12);

const ZONE = `BEGIN:VTIMEZONE
TZID:Europe/Berlin
BEGIN:DAYLIGHT
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
TZNAME:CEST
DTSTART:19810329T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
END:DAYLIGHT
BEGIN:STANDARD
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
TZNAME:CET
DTSTART:19961027T030000
RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU
END:STANDARD
END:VTIMEZONE`;

function stamp(time: number): string {
  return new Date(time).toISOString().replace(/[-:]|\.\d+/g, '').slice(0, 15);
}

/** About 1 to 4 KB, as apps write them. Spread over eight years; every tenth one repeats. */
function eventText(at: number, text: string): string {
  const start = NOW - 7 * 365 * DAY + (at * 7919 % (8 * 365)) * DAY;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Altay//Measurement//EN',
    ZONE,
    'BEGIN:VEVENT',
    `UID:event-${at}@example.org`,
    `DTSTAMP:${stamp(start - 30 * DAY)}Z`,
    `DTSTART;TZID=Europe/Berlin:${stamp(start)}`,
    `DTEND;TZID=Europe/Berlin:${stamp(start + DAY / 24)}`,
    `SUMMARY:${text} ${at}`,
    'LOCATION:Main Street 1\\, Springfield',
    `DESCRIPTION:${'Bring the papers and the keys. '.repeat(at * 31 % 70)}`,
    ...(at % 10 === 0 ? ['RRULE:FREQ=WEEKLY;COUNT=20'] : []),
    ...(at % 4 === 0
      ? ['ATTENDEE;CN=Ben;PARTSTAT=ACCEPTED:mailto:ben@example.org']
      : []),
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'DESCRIPTION:Reminder',
    'TRIGGER:-PT15M',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ];
  return lines.join('\n').replaceAll('\n', '\r\n');
}

function nameOf(at: number): string {
  return `event ${at}.ics`;
}

async function make(folder: string, count: number): Promise<void> {
  for (const role of ROLES) {
    await Deno.mkdir(`${folder}/${role}`, { recursive: true });
  }
  await using home = new TestNode({ dir: `${folder}/home` });
  await using facade = new TestNode({
    dir: `${folder}/facade`,
    role: 'facade',
  });
  await home.pair();
  await facade.pair();
  const entry = newEntry(PATH);
  const phone = await newPhone([entry]);
  await addToHome(home, [entry], [phone]);
  await giveDevice(facade, phone);
  const keys = await collectionKeys(entry);
  const contentType = 'text/calendar; charset=utf-8';
  for (let start = 0; start < count; start += 500) {
    await home.store.write(async (db) => {
      const draft = new Draft(home.store.run, db);
      const edit = {
        collection: entry.id,
        key: sealingKey(db, entry),
        replaces: [],
        time: home.clock.now(),
      };
      for (let at = start; at < Math.min(start + 500, count); at++) {
        await draft.seal(keys, edit, {
          kind: 'item',
          name: nameOf(at),
          contentType,
          uid: `event-${at}@example.org`,
          body: eventText(at, 'Meeting'),
        });
      }
      home.store.commit(() =>
        applyDraft(home.store, db, draft, home.clock.now())
      );
    });
  }
  // Some have a history, and some are gone.
  const calendar = await open(home, phone, PATH);
  for (let at = 0; at < count; at += 40) {
    home.clock.tick();
    const body = eventText(at, 'Moved');
    etagOf(await calendar.put(nameOf(at), { contentType, body }, {}));
    if (at % 80 === 0) etagOf(await calendar.remove(nameOf(at + 1), {}));
  }
  await send(home, facade);
  const names = (await calendar.list() as { items: { name: string }[] })
    .items.map(({ name }) => name);
  const made: Made = { password: phone.password, names };
  await Deno.writeTextFile(`${folder}/made.json`, JSON.stringify(made));
}

/** The server process. Says its port, and ends when its input ends. */
async function serve(path: string, role: Role): Promise<void> {
  const store = new Store({ path, role, logins: QUICK_LOGINS });
  const handler = await createDav({
    vault: new StoreVault(store, content),
    content,
    mayCreate: role === 'home',
  });
  const server = Deno.serve({
    port: 0,
    hostname: '127.0.0.1',
    onListen: ({ port }) => console.log(`port ${port}`),
  }, handler);
  await Deno.stdin.read(new Uint8Array(1));
  await server.shutdown();
  await store.close();
}

type Asked = { method: string; path: string; body: string; depth?: string };
type Ask = (what: Asked) => Promise<{ text: string; ms: number }>;

/** The router writes lines of its own before. */
async function portIn(
  output: ReadableStreamDefaultReader<Uint8Array>,
): Promise<string> {
  let text = '';
  while (true) {
    const { done, value } = await output.read();
    if (done) throw new Error('the server did not start');
    text += new TextDecoder().decode(value);
    const found = /^port (\d+)\n/m.exec(text);
    if (found !== null) return found[1];
  }
}

/** Runs `work` against a new process with a copy of the calendar. */
async function withProcess(
  folder: string,
  role: Role,
  { password }: Made,
  work: (ask: Ask) => Promise<void>,
): Promise<void> {
  const copy = await Deno.makeTempDir({ prefix: 'measure-' });
  const path = `${copy}/altay.sqlite`;
  await Deno.copyFile(`${folder}/${role}/altay.sqlite`, path);
  const child = new Deno.Command(Deno.execPath(), {
    args: ['run', '-A', import.meta.filename!, 'serve', path, role],
    stdin: 'piped',
    stdout: 'piped',
  }).spawn();
  const output = child.stdout.getReader();
  try {
    const port = await portIn(output);
    const ask: Ask = async ({ method, path, body, depth = '1' }) => {
      const start = performance.now();
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        body,
        headers: {
          authorization: basic(USER, password),
          'content-type': method === 'PUT' ? 'text/calendar' : 'text/xml',
          depth,
        },
      });
      const text = await response.text();
      const ms = performance.now() - start;
      if (!response.ok) throw new Error(`${method} gave ${response.status}`);
      return { text, ms };
    };
    await ask(SMALL);
    await work(ask);
  } finally {
    await child.stdin.close();
    await output.cancel();
    await child.status;
    await Deno.remove(copy, { recursive: true });
  }
}

const NAMESPACES = 'xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"';
const ETAG = '<prop><getetag/></prop>';

function report(body: string): Asked {
  return { method: 'REPORT', path: URL_PATH, body };
}

function sync(token: string): Asked {
  return report(
    `<sync-collection ${NAMESPACES}><sync-token>${token}</sync-token><sync-level>1</sync-level>${ETAG}</sync-collection>`,
  );
}

function tokenIn(text: string): string {
  return /<d:sync-token>([^<]+)</.exec(text)![1];
}

/** What an app asks to see whether anything is new. */
const SMALL: Asked = {
  method: 'PROPFIND',
  path: URL_PATH,
  depth: '0',
  body: `<propfind ${NAMESPACES}><prop><sync-token/></prop></propfind>`,
};

const LIST = sync('');

const PROPFIND: Asked = {
  method: 'PROPFIND',
  path: URL_PATH,
  body: `<propfind ${NAMESPACES}>${ETAG}</propfind>`,
};

const QUERY = report(
  `<C:calendar-query ${NAMESPACES}>${ETAG}<C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"><C:time-range start="${
    stamp(NOW - 90 * DAY)
  }Z"/></C:comp-filter></C:comp-filter></C:filter></C:calendar-query>`,
);

function multiget(names: string[]): Asked {
  const hrefs = names.map((name) =>
    `<href>${URL_PATH}${encodeURIComponent(name)}</href>`
  );
  return report(
    `<C:calendar-multiget ${NAMESPACES}><prop><getetag/><C:calendar-data/></prop>${
      hrefs.join('')
    }</C:calendar-multiget>`,
  );
}

function fifty(names: string[]): string[] {
  return names.filter((_, at) => at % Math.floor(names.length / 50) === 0)
    .slice(0, 50);
}

function median(values: number[]): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
}

type Case = (ask: Ask) => Promise<number>;

function casesFor({ names }: Made): Record<string, Case> {
  const once = (what: Asked): Case => async (ask) => (await ask(what)).ms;
  let saves = 0;
  return {
    'list, empty token': once(LIST),
    'PROPFIND of ETags': once(PROPFIND),
    'multiget of 50': once(multiget(fifty(names))),
    'query, 90 days': once(QUERY),
    'nothing new': async (ask) => {
      const token = tokenIn((await ask(SMALL)).text);
      return (await ask(sync(token))).ms;
    },
    'save one': once({
      method: 'PUT',
      path: `${URL_PATH}new.ics`,
      get body() {
        return eventText(1_000_000, `Saved ${saves++}`);
      },
    }),
  };
}

/** How long small requests take, one after the other, while `large` is answered. And how long that takes. */
async function during(
  ask: Ask,
  large: Asked | null,
): Promise<{ waits: number[]; ms: number }> {
  let running = true;
  const waits: number[] = [];
  const main = large === null
    ? new Promise<{ ms: number }>((resolve) =>
      setTimeout(() => resolve({ ms: 1000 }), 1000)
    )
    : ask(large);
  const done = main.finally(() => running = false);
  while (running) waits.push((await ask(SMALL)).ms);
  return { waits, ms: (await done).ms };
}

async function measure(folder: string, repeats: number): Promise<void> {
  const made: Made = JSON.parse(
    await Deno.readTextFile(`${folder}/made.json`),
  );
  const show = (...columns: (string | number)[]) =>
    console.log(
      columns.map((one) => typeof one === 'number' ? one.toFixed(0) : one)
        .join('\t'),
    );
  for (const role of ROLES) {
    show(role, 'cold', 'warm', 'least', 'most');
    for (const [name, run] of Object.entries(casesFor(made))) {
      await withProcess(folder, role, made, async (ask) => {
        const cold = await run(ask);
        const warm: number[] = [];
        for (let i = 0; i < repeats; i++) warm.push(await run(ask));
        show(
          name,
          cold,
          median(warm),
          Math.min(...warm),
          Math.max(...warm),
        );
      });
    }
    await withProcess(folder, role, made, async (ask) => {
      show('small requests', 'median', 'most', 'number', 'large one');
      const large = {
        'alone': null,
        'during list': LIST,
        'during query': QUERY,
      };
      for (const [name, asked] of Object.entries(large)) {
        const waits: number[] = [];
        const took: number[] = [];
        for (let i = 0; i < 3; i++) {
          const one = await during(ask, asked);
          waits.push(...one.waits);
          took.push(one.ms);
        }
        show(
          name,
          median(waits),
          Math.max(...waits),
          waits.length,
          median(took),
        );
      }
    });
  }
}

/** The one part that is new in each process is the view inside the tokens. */
function withoutView(text: string): string {
  return text.replace(/(urn:altay:sync:1:[a-z2-7]{26}:)[a-z2-7]{26}/g, '$1');
}

async function answers(folder: string, file: string): Promise<void> {
  const made: Made = JSON.parse(
    await Deno.readTextFile(`${folder}/made.json`),
  );
  const all: Record<string, string> = {};
  for (const role of ROLES) {
    await withProcess(folder, role, made, async (ask) => {
      const everything = multiget([...made.names, 'missing.ics']);
      const contents = `<propfind ${NAMESPACES}><allprop/></propfind>`;
      const asked = {
        LIST,
        PROPFIND,
        QUERY,
        SMALL,
        everything,
        contents: { ...PROPFIND, body: contents },
      };
      for (const [name, what] of Object.entries(asked)) {
        all[`${role} ${name}`] = withoutView((await ask(what)).text);
      }
      // Changes since the beginning are all of them, in the order of their positions.
      const token = tokenIn((await ask(SMALL)).text);
      const first = token.replace(/^((?:[^:]+:){6})\d+/, '$10');
      all[`${role} changes`] = withoutView((await ask(sync(first))).text);
    });
  }
  await Deno.writeTextFile(file, JSON.stringify(all, null, 1));
  for (const [name, text] of Object.entries(all)) {
    console.log(`${name}\t${text.length} characters`);
  }
}

const [command, folder, third] = Deno.args;
switch (command) {
  case 'make':
    await make(folder, Number(third));
    break;
  case 'run':
    await measure(folder, Number(third ?? 5));
    break;
  case 'answers':
    await answers(folder, third);
    break;
  case 'serve':
    await serve(folder, third as Role);
    break;
  default:
    console.error(
      'Use: make, run or answers. See the first lines of the file.',
    );
    Deno.exit(2);
}
