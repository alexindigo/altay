import { assertEquals } from '@std/assert';
import type { Link, Minute } from '../../src/admin/types.ts';
import { accessWords, grantable, losers } from '../../web/src/client/access.ts';
import { colorChoices, dotLook } from '../../web/src/client/colors.ts';
import {
  capital,
  collectionNoun,
  contentsIcon,
  contentsName,
  createFormats,
  duration,
  firstName,
  initials,
  listOf,
  plural,
} from '../../web/src/client/format.ts';
import {
  describeLink,
  describeMinutes,
  downWords,
  linkNotice,
  pairingWords,
  spans,
} from '../../web/src/client/link.ts';
import { formats, NOW } from './sample.ts';

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;

Deno.test('times are in words of the reader', () => {
  assertEquals(formats.heading(NOW), 'Saturday, Dec 26 / 10:42 AM');
  assertEquals(formats.moment(NOW - MINUTE, NOW), '10:41 AM');
  assertEquals(formats.stamp(NOW, NOW), 'Today, 10:42 AM');
  assertEquals(formats.moment(NOW - DAY, NOW), 'Yesterday, 10:42 AM');
  assertEquals(formats.moment(NOW - 3 * DAY, NOW), 'Dec 23, 10:42 AM');
  assertEquals(formats.day(NOW - 400 * DAY, NOW), 'Nov 21, 2025');
  assertEquals(formats.date(NOW), 'Dec 26, 2026');
  assertEquals(formats.fullDate(NOW), 'December 26, 2026');
  assertEquals(formats.past(NOW, NOW), 'today at 10:42 AM');
  assertEquals(formats.past(NOW - 3 * DAY, NOW), 'on Dec 23 at 10:42 AM');
  assertEquals(createFormats(false, 'UTC').time(NOW), '15:42');
  assertEquals(createFormats(false, 'UTC').time(Date.UTC(2026, 0, 1)), '00:00');
});

Deno.test('yesterday is the day before, also when the clocks change', () => {
  const now = Date.parse('2026-11-01T23:30:00-05:00');
  const at = Date.parse('2026-10-31T12:00:00-04:00');
  assertEquals(formats.day(at, now), 'Yesterday');
  assertEquals(formats.day(at - DAY, now), 'Oct 30');
  const spring = Date.parse('2026-03-09T00:30:00-04:00');
  assertEquals(formats.day(spring - DAY, spring), 'Mar 7');
});

Deno.test('the time in an event is not converted', () => {
  const far = createFormats(true, 'Asia/Tokyo');
  const at = { date: '2026-12-27', time: '17:00', zone: 'America/New_York' };
  assertEquals(far.eventTime(at), '5:00 PM');
  assertEquals(far.eventTime({ ...at, time: null }), null);
  assertEquals(far.eventDay(at.date), 'Dec 27');
  assertEquals(far.eventDate(at.date), 'Sunday, Dec 27, 2026');
});

Deno.test('lengths of time', () => {
  assertEquals(duration(20_000), 'less than a minute');
  assertEquals(duration(-2 * MINUTE), '2 minutes');
  assertEquals(duration(90 * MINUTE), '1 hour 30 minutes');
  assertEquals(duration(2 * DAY), '2 days');
});

Deno.test('names and lists', () => {
  assertEquals(plural(1, 'person', 'people'), '1 person');
  assertEquals(plural(0, 'device'), '0 devices');
  assertEquals(firstName('  Jun Vale'), 'Jun');
  assertEquals(initials('Theo Alexandrov-Winterbourne'), 'TA');
  assertEquals(initials('nina'), 'N');
  assertEquals(initials(''), '');
  assertEquals(listOf([]), '');
  assertEquals(listOf(['a', 'b', 'c']), 'a, b and c');
});

Deno.test('a collection is called by everything that it is for', () => {
  assertEquals(contentsName(['events']), 'Events');
  assertEquals(contentsName(['tasks']), 'Tasks');
  assertEquals(contentsName(['events', 'tasks']), 'Events and tasks');
  assertEquals(
    contentsName(['events', 'tasks', 'notes']),
    'Events, tasks and notes',
  );
  assertEquals(contentsName(['contacts']), 'Address book');
  assertEquals(collectionNoun(['events', 'tasks']), 'calendar');
  assertEquals(collectionNoun(['contacts']), 'address book');
  assertEquals(contentsIcon(['tasks']), 'tasks');
  assertEquals(contentsIcon(['events', 'tasks']), 'calendars');
  assertEquals(contentsIcon(['contacts']), 'book');
});

Deno.test('colors: known, chosen in an app, and nonsense', () => {
  assertEquals(dotLook('#108176'), { tone: 'pine', custom: null });
  assertEquals(dotLook('#FF00AA'), { tone: '', custom: '#FF00AA' });
  assertEquals(dotLook('red;x'), { tone: '', custom: null });
  assertEquals(dotLook(null), { tone: '', custom: null });
  assertEquals(colorChoices(null).length, 4);
  assertEquals(colorChoices('#ff00aa')[0].value, '#ff00aa');
});

Deno.test('access that can be given again', () => {
  const base = {
    device: { id: 'd', name: 'D', kind: 'davx5' as const },
    person: { id: 'p', name: 'P', username: 'p' },
    collection: {
      id: 'c',
      name: 'C',
      color: null,
      contents: ['events' as const],
    },
  };
  const from = (
    backup: 'read' | 'write' | null,
    away: 'read' | 'write' | null,
    now: 'read' | 'write' | null,
  ) => grantable({ ...base, backup, away, now });
  assertEquals(from('write', 'read', 'read'), 'write');
  assertEquals(from('read', null, null), 'read');
  assertEquals(from(null, 'write', null), 'write');
  assertEquals(from('write', 'read', 'write'), null);
  assertEquals(accessWords(null), 'no access');
  assertEquals(capital(accessWords('write')), 'Can change');
  assertEquals(
    losers({
      ...base.collection,
      owner: base.person,
      shares: [{
        person: { id: 'q', name: 'Q Vale', username: 'q' },
        access: 'read',
      }],
    }),
    'P and Q',
  );
});

const pattern = (text: string): Minute[] =>
  [...text].map((one) => one === 'u' ? 'up' : one === 'd' ? 'down' : 'unknown');

Deno.test('the strip in words', () => {
  const at = (index: number) => `m${index}`;
  assertEquals(spans(pattern('uudd')).length, 2);
  assertEquals(describeMinutes(pattern('uuuu'), at), 'In order throughout.');
  assertEquals(
    describeMinutes(pattern('udduu'), at),
    'Out of reach from m1 until m3.',
  );
  assertEquals(
    describeMinutes(pattern('??uud'), at),
    'No reading from m0 until m2. Out of reach since m4.',
  );
  assertEquals(describeMinutes(pattern('dd'), at), 'Out of reach throughout.');
});

Deno.test('the link in words', () => {
  const up: Exclude<Link, { state: 'none' }> = {
    state: 'up',
    address: '203.0.113.7',
    port: 8443,
    unanswered: false,
    since: NOW - 11 * MINUTE,
    checking: false,
    nextCheck: NOW + 3 * MINUTE,
    lastSync: NOW - 2 * MINUTE,
    inSync: true,
    problem: null,
    waits: null,
    clockDifference: 0,
    minutes: pattern('u'.repeat(30)),
  };
  const say = (link: Link, context = {}) => {
    const { title, status, look } = describeLink(link, NOW, formats, context);
    return [look, title, status];
  };
  const checked = 'Checked 2 minutes ago';
  assertEquals(say(up), ['linked', 'Everything is in sync', checked]);
  const ago = (ms: number) => say({ ...up, lastSync: NOW - ms })[2];
  assertEquals([ago(0), ago(MINUTE), ago(5 * MINUTE)], [
    'Checked just now',
    'Checked 1 minute ago',
    'Checked 5 minutes ago',
  ]);
  assertEquals(say({ ...up, checking: true })[2], 'Checking now');
  assertEquals(
    say({ ...up, inSync: false })[1],
    'Changes are on their way',
  );
  assertEquals(
    say(up, { certificate: 'waiting' })[1],
    'The public server answers',
  );
  const back = {
    ...up,
    minutes: pattern(`${'d'.repeat(10)}${'u'.repeat(20)}`),
  };
  assertEquals(say(back), ['linked', 'Back in sync', checked]);
  const down: Link = { ...up, state: 'down' };
  const title = 'The public server cannot be reached';
  assertEquals(say(down), ['down', title, 'Since 10:31 AM']);
  assertEquals(say({ ...down, checking: true }), [
    'retry',
    title,
    'Trying now',
  ]);
  const checks = (link: Link) => {
    const { record } = describeLink(link, NOW, formats);
    return [record?.first, record?.second];
  };
  assertEquals(checks(up), ['Next check at 10:45 AM', null]);
  assertEquals(checks({ ...up, nextCheck: null }), [
    'Last check 10:40 AM',
    null,
  ]);
  assertEquals(checks(down), [
    'Last check 10:40 AM',
    'Next try at 10:45 AM',
  ]);
  assertEquals(say({ state: 'none' }), [
    'local',
    'Syncing at home',
    'Home only',
  ]);
  assertEquals(say({ state: 'none' }, { first: true })[1], 'Ready to connect');
  const { record } = describeLink(
    { ...up, lastSync: null, minutes: pattern(`?${'u'.repeat(29)}`) },
    NOW,
    formats,
  );
  assertEquals(
    say({ ...up, lastSync: null, checking: true }),
    ['first', 'The first check is under way', 'Checking now'],
  );
  assertEquals(
    checks({ ...down, lastSync: null })[0],
    'No check since Home started',
  );
  assertEquals([record?.from, record?.to], ['10:13 AM', '10:42 AM']);
  assertEquals(record?.someUnknown, true);
});

Deno.test('while the link waits for something at Home, nobody says that the public server is out of reach', () => {
  for (const waits of ['answer', 'decision', 'space'] as const) {
    for (const checking of [false, true]) {
      const link: Link = {
        state: 'down',
        address: '203.0.113.7',
        port: 8443,
        unanswered: false,
        since: NOW - 11 * MINUTE,
        checking,
        nextCheck: NOW + MINUTE,
        lastSync: NOW - 12 * MINUTE,
        inSync: false,
        problem: null,
        waits,
        clockDifference: 0,
        minutes: pattern(`${'u'.repeat(18)}${'?'.repeat(12)}`),
      };
      const { look, title, status, record } = describeLink(link, NOW, formats);
      assertEquals([look, status], ['waits', 'Since 10:31 AM']);
      assertEquals([record?.first, record?.second], [
        'Last check 10:30 AM',
        null,
      ]);
      const all = JSON.stringify([title, record, linkNotice(link)]);
      assertEquals(/reach|try|answers? not/i.test(all), false, all);
    }
  }
});

Deno.test('a link that is down says what is true: only who gets no answer is out of reach', () => {
  const titles = {
    'storage-full': 'Syncing waits for space on the public server',
    version: 'The two servers need the same version of Altay',
    refused: 'The public server has to be paired again',
    failed: 'The two servers are not syncing',
    'false-marks': 'The two servers are not syncing',
  } as const;
  for (const [problem, title] of Object.entries(titles)) {
    const link: Link = {
      state: 'down',
      address: '203.0.113.7',
      port: 8443,
      unanswered: false,
      since: NOW - 11 * MINUTE,
      checking: false,
      nextCheck: null,
      lastSync: null,
      inSync: false,
      problem: problem as keyof typeof titles,
      waits: null,
      clockDifference: 0,
      minutes: pattern('?'.repeat(30)),
    };
    const view = describeLink(link, NOW, formats);
    assertEquals([view.look, view.title], ['waits', title]);
    // The notice beside it says something else, not the same again.
    assertEquals(linkNotice(link)!.title === title, false);
    assertEquals(/reach/.test(downWords(link)), false);
    // Only what is tried again is said to be.
    const again = { ...link, nextCheck: NOW + MINUTE };
    assertEquals(downWords(link).includes('tries again'), false);
    assertEquals(downWords(again).includes('tries again'), true);
    assertEquals(
      describeLink(again, NOW, formats).record?.second,
      'Next try at 10:43 AM',
    );
    // Nobody answers, or not the right one: that is out of reach.
    for (const other of [null, 'no-address', 'wrong-server'] as const) {
      assertEquals(
        describeLink({ ...link, problem: other }, NOW, formats).title,
        'The public server cannot be reached',
      );
    }
    // What was wrong before is still known, but now nobody answers.
    const gone = { ...link, unanswered: true };
    const { look, title: now } = describeLink(gone, NOW, formats);
    assertEquals([look, now], ['down', 'The public server cannot be reached']);
    assertEquals(downWords(gone).includes('can be reached again'), true);
  }
});

Deno.test('what is wrong with the link names the address when that can be the reason', () => {
  const down = {
    state: 'down',
    address: '203.0.113.7',
    port: 8443,
    unanswered: true,
    since: NOW,
    checking: false,
    nextCheck: null,
    lastSync: NOW,
    inSync: false,
    problem: null,
    waits: null,
    clockDifference: 0,
    minutes: pattern('d'),
  } as const;
  const about = (change: Partial<Link & { state: 'down' }>) => {
    const notice = linkNotice({ ...down, ...change });
    return notice &&
      [notice.leadsTo, notice.text.includes('203.0.113.7, port 8443')];
  };
  assertEquals(linkNotice({ state: 'none' }), null);
  assertEquals(about({}), ['serverAddress', true]);
  // The first try is still going on.
  assertEquals(about({ unanswered: false }), null);
  assertEquals(about({ unanswered: false, problem: 'wrong-server' }), [
    'serverAddress',
    true,
  ]);
  assertEquals(about({ address: null, problem: 'no-address' }), [
    'serverAddress',
    false,
  ]);
  assertEquals(about({ problem: 'refused' }), [null, false]);
  assertEquals(about({ unanswered: false, waits: 'answer' }), ['home', false]);
});

Deno.test('a pairing that finds nobody, or somebody else, says where it looked', () => {
  for (const code of ['server_unreachable', 'wrong_server'] as const) {
    const { text } = pairingWords(code, '203.0.113.7', 5232);
    assertEquals(
      text.includes('203.0.113.7, port 5232.') ||
        text.includes('203.0.113.7, port 5232 '),
      true,
    );
  }
  assertEquals(
    pairingWords('server_unreachable', '203.0.113.7', null).text
      .startsWith('Home tried 203.0.113.7.'),
    true,
  );
});
