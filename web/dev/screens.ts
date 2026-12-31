// Every screen of the design, by the name that it has there, and further states that the design describes in words.
export type Screen = {
  name: string;
  title: string;
  scenario: string;
  /** Who is signed in, when it is not the admin. */
  as?: string;
  hash: string;
  /** What has to be done on the page to get there. */
  steps?:
    | 'sign-in'
    | 'code'
    | 'typed-code'
    | 'person'
    | 'expired'
    | 'unreachable'
    | 'public-name'
    | 'exposed'
    | 'again'
    | 'over'
    | {
      connect: 'iPhone' | 'Mac' | 'DAVx5' | 'Thunderbird';
      /** With every explanation open. */
      unfold?: boolean;
      /** What the device has done since then. */
      then?: 'loaded' | 'connected';
      /** The page is loaded again after that. */
      reload?: boolean;
    };
  /** Opened by the name of the home machine, as `altay.home`, because a phone cannot open `127.0.0.1`. */
  named?: boolean;
  /** On which phone the browser runs. */
  agent?: 'iphone' | 'android';
  /** Not one of the pictures of the design. */
  extra?: boolean;
};

const screen = (
  name: string,
  title: string,
  hash: string,
  more: Partial<Screen> = {},
): Screen => ({ name, title, hash, scenario: 'everyday', ...more });

const extra = (
  name: string,
  title: string,
  hash: string,
  scenario: string,
  more: Partial<Screen> = {},
): Screen => screen(name, title, hash, { scenario, extra: true, ...more });

const member = { as: 'jun' };

export const screens: Screen[] = [
  extra('x-checking', 'Checking now', '#/', 'checking'),
  extra('x-first-check', 'The first check', '#/server', 'first-check'),
  extra('x-sending', 'Changes on their way', '#/', 'sending'),
  screen('home', 'Overview', '#/'),
  screen('down', 'Public server out of reach', '#/', { scenario: 'down' }),
  screen('reconnecting', 'Trying again', '#/', { scenario: 'reconnecting' }),
  screen('attention', 'Needs attention', '#/', { scenario: 'attention' }),
  screen('local', 'Home only', '#/', { scenario: 'local' }),
  screen('first', 'First day', '#/', { scenario: 'first' }),
  screen('why', 'About the public server', '#/server', { scenario: 'local' }),
  screen('pair', 'Pair a public server', '#/server/pair', {
    scenario: 'local',
  }),
  screen('expired', 'Pairing code expired', '#/server/pair', {
    scenario: 'local',
    steps: 'expired',
  }),
  screen('server', 'Paired and healthy', '#/server'),
  screen('waiting', 'Waiting for certificate', '#/server', {
    scenario: 'waiting',
  }),
  screen('failed', 'Certificate failed', '#/server', { scenario: 'failed' }),
  screen('unpair', 'Remove public server', '#/server/remove'),
  screen('setup', 'One-time setup code', '#/', { scenario: 'setup' }),
  screen('first-person', 'First person', '#/', {
    scenario: 'setup',
    steps: 'code',
  }),
  screen('first-calendar', 'First calendar', '#/', {
    scenario: 'setup',
    steps: 'person',
  }),
  screen('signin', 'Sign in', '#/', { scenario: 'signed-out' }),
  screen('paused', 'Sign-in paused', '#/', {
    scenario: 'paused',
    steps: 'sign-in',
  }),
  screen('people', 'People', '#/people'),
  screen('add-person', 'Add a person', '#/people/add'),
  screen('person', 'Person details', '#/people/jun'),
  screen('remove-person', 'Remove a person', '#/people/jun/remove'),
  screen('devices', 'Devices', '#/devices'),
  screen('add-device', 'Add a device', '#/devices/add/jun'),
  screen('iphone', 'Add / iPhone', '#/devices/add/jun', {
    named: true,
    steps: { connect: 'iPhone' },
  }),
  screen('mac', 'Add / Mac', '#/devices/add/jun', {
    named: true,
    steps: { connect: 'Mac' },
  }),
  screen('davx', 'Add / DAVx5', '#/devices/add/jun', {
    steps: { connect: 'DAVx5' },
  }),
  screen('thunderbird', 'Add / Thunderbird', '#/devices/add/jun', {
    steps: { connect: 'Thunderbird' },
  }),
  screen('device', 'Device details', '#/devices/jun-phone'),
  screen('remove-device', 'Remove a device', '#/devices/jun-phone/remove'),
  screen('pending', 'Removal pending', '#/devices', { scenario: 'down' }),
  screen('calendars', 'Calendars and address books', '#/calendars'),
  screen('calendar', 'Calendar and sharing', '#/calendars/weekends'),
  screen('book', 'Address book and sharing', '#/calendars/contacts'),
  screen('create-calendar', 'New calendar', '#/calendars/new'),
  screen('create-book', 'New address book', '#/calendars/new-book'),
  screen('remove-calendar', 'Remove calendar', '#/calendars/weekends/remove'),
  screen('remove-book', 'Remove address book', '#/calendars/contacts/remove'),
  screen('my-devices', 'My devices', '#/my/devices', member),
  screen('my-device', 'My phone', '#/my/devices/jun-phone', member),
  screen('my-calendars', 'My calendars', '#/my/calendars', member),
  screen('conflicts', 'Conflicts and history', '#/conflicts', {
    scenario: 'attention',
  }),
  screen('clear', 'No conflicts', '#/conflicts'),
  screen('conflict', 'Compare two edits', '#/conflicts/concert', {
    scenario: 'attention',
  }),
  screen('refused', 'Edit not applied', '#/refused/concert', {
    scenario: 'attention',
  }),
  screen('refused-deleted', 'Edit to a deleted event', '#/refused/concert', {
    scenario: 'edit-to-deleted',
  }),
  screen('history-deleted', 'Deleted event history', '#/history/concert', {
    scenario: 'edit-to-deleted',
  }),
  screen(
    'history-after',
    'History after conflict deletion',
    '#/history/concert',
  ),
  screen('conflict-settings', 'Delete conflicts', '#/settings/conflicts'),
  screen('history', 'Event history', '#/history/concert', {
    scenario: 'attention',
  }),
  screen('unreadable', 'Unreadable edit', '#/unreadable/edit-1', {
    scenario: 'attention',
  }),
  screen('review', 'Check devices and access', '#/recovery', {
    scenario: 'restored',
  }),
  screen('unrecoverable', 'Calendar could not be recovered', '#/recovery', {
    scenario: 'unrecoverable',
  }),
  screen('repair', 'Pair again after restore', '#/recovery/pair', {
    scenario: 'restored-unpaired',
  }),
  screen('settings', 'Settings', '#/settings'),
  screen('name', 'Public name', '#/settings/name'),
  screen('password', 'Web password', '#/settings/password'),
  screen('browsers', 'Signed-in browsers', '#/settings/browsers'),
  screen('backup', 'Backup', '#/settings/backup'),
  screen('about', 'About Altay', '#/settings/about'),
  extra('x-no-answer', 'Public server does not answer', '#/server', 'down'),
  extra(
    'x-no-answer-long',
    'Public server with a long name does not answer',
    '#/server',
    'no-answer-long',
  ),
  extra('x-no-address', 'No address yet', '#/server', 'no-address'),
  extra('x-no-address-home', 'No address yet: overview', '#/', 'no-address'),
  extra(
    'x-wrong-server',
    'Another server answers',
    '#/server',
    'wrong-server',
  ),
  extra(
    'x-address',
    'Address of the public server',
    '#/server/address',
    'everyday',
  ),
  extra(
    'x-address-name',
    'The public name is no address',
    '#/server/address',
    'everyday',
    { steps: 'public-name' },
  ),
  extra(
    'x-pair-no-answer',
    'Pairing: no answer',
    '#/server/pair',
    'local',
    { steps: 'unreachable' },
  ),
  extra(
    'x-certificate-unreachable',
    'Certificate service not reached',
    '#/server',
    'certificate-unreachable',
  ),
  extra('x-port-closed', 'Port 80 is closed', '#/server', 'port-closed'),
  extra('x-restarted', 'Home was restarted, link down', '#/', 'restarted'),
  extra('x-storage-full', 'Public server full', '#/', 'storage-full'),
  extra('x-false-marks', 'False information', '#/server', 'false-marks'),
  extra('x-home-full', 'Home full', '#/', 'home-full'),
  extra('x-nameless', 'A calendar without a name', '#/', 'nameless'),
  extra(
    'x-false-marks-down',
    'False information, and now nobody answers',
    '#/',
    'false-marks-down',
  ),
  extra('x-version-home', 'Different versions', '#/', 'version'),
  extra('x-version', 'Different versions: the server', '#/server', 'version'),
  extra('x-refused-home', 'Not accepted', '#/', 'refused'),
  extra('x-link-failed', 'Not understood', '#/', 'link-failed'),
  extra(
    'x-storage-full-down',
    'Public server full, nothing crosses',
    '#/',
    'storage-full-down',
  ),
  extra('x-keys-left', 'Keys not replaced yet', '#/', 'keys-left'),
  extra(
    'x-expired-files',
    'Certificate files have expired',
    '#/server',
    'expired-files',
  ),
  extra('x-unusable', 'Certificate not used', '#/', 'unusable-certificate'),
  extra(
    'x-untrusted',
    'Certificate not trusted',
    '#/',
    'untrusted-certificate',
  ),
  extra('x-asked', 'Did you restore Home?', '#/', 'asked'),
  extra(
    'x-asked-server',
    'Did you restore? Public server',
    '#/server',
    'asked',
  ),
  extra('x-paused-home', 'The restore is paused', '#/', 'unrecoverable'),
  extra(
    'x-home-full-link',
    'Home full, and the link waits',
    '#/',
    'home-full-link',
  ),
  extra('x-asked-no', 'Did not restore', '#/server/remove/exposed', 'asked'),
  extra('x-restored', 'Restore waits for a review', '#/', 'restored'),
  extra('x-many', 'Many conflicts', '#/', 'many'),
  extra(
    'x-no-certificate',
    'No valid certificate',
    '#/server',
    'no-certificate',
  ),
  extra(
    'x-local-no-certificate',
    'No public server, no certificate',
    '#/server',
    'local-no-certificate',
  ),
  extra('x-wait-device', 'Devices must wait', '#/devices/add', 'waiting'),
  extra('x-setup-code', 'The longest setup code', '#/', 'setup', {
    steps: 'typed-code',
  }),
  extra('x-no-devices', 'No devices', '#/devices', 'first'),
  extra(
    'x-iphone-itself',
    'Add / iPhone, on the iPhone',
    '#/devices/add/jun',
    'everyday',
    { steps: { connect: 'iPhone' }, named: true, agent: 'iphone' },
  ),
  extra(
    'x-iphone-loaded',
    'Add / iPhone, the profile was loaded',
    '#/devices/add/jun',
    'everyday',
    { steps: { connect: 'iPhone', then: 'loaded' }, named: true },
  ),
  extra(
    'x-iphone-connected',
    'Add / iPhone, connected',
    '#/devices/add/jun',
    'everyday',
    { steps: { connect: 'iPhone', then: 'connected' }, named: true },
  ),
  extra(
    'x-davx-connected',
    'Add / DAVx5, connected',
    '#/devices/add/jun',
    'local',
    { steps: { connect: 'DAVx5', then: 'connected' } },
  ),
  extra(
    'x-iphone-loaded-again',
    'Add / iPhone, loaded, and the page opened again',
    '#/devices/add/jun',
    'everyday',
    { steps: { connect: 'iPhone', then: 'loaded', reload: true }, named: true },
  ),
  extra(
    'x-iphone-connected-again',
    'Add / iPhone, connected, and the page opened again',
    '#/devices/add/jun',
    'everyday',
    {
      steps: { connect: 'iPhone', then: 'connected', reload: true },
      named: true,
    },
  ),
  extra(
    'x-iphone-unsigned',
    'Add / iPhone, without a certificate to sign with',
    '#/devices/add/jun',
    'unsigned',
    { steps: { connect: 'iPhone' }, named: true },
  ),
  extra(
    'x-iphone-unverified',
    'Add / iPhone, with a certificate of an unknown authority',
    '#/devices/add/jun',
    'unverified',
    { steps: { connect: 'iPhone' }, named: true },
  ),
  extra(
    'x-iphone-itself-unverified',
    'Add / iPhone, on the iPhone, with a certificate of an unknown authority',
    '#/devices/add/jun',
    'unverified',
    { steps: { connect: 'iPhone' }, named: true, agent: 'iphone' },
  ),
  extra(
    'x-iphone-unfolded',
    'Add / iPhone, everything open',
    '#/devices/add/jun',
    'everyday',
    { steps: { connect: 'iPhone', unfold: true }, named: true },
  ),
  extra(
    'x-iphone-itself-unfolded',
    'Add / iPhone, on the iPhone, everything open',
    '#/devices/add/jun',
    'everyday',
    {
      steps: { connect: 'iPhone', unfold: true },
      named: true,
      agent: 'iphone',
    },
  ),
  extra(
    'x-davx-unfolded',
    'Add / DAVx5, everything open',
    '#/devices/add/jun',
    'everyday',
    { steps: { connect: 'DAVx5', unfold: true } },
  ),
  extra(
    'x-iphone-over',
    'Add / iPhone, the time is over',
    '#/devices/add/jun',
    'short-address',
    { steps: 'over', named: true },
  ),
  extra(
    'x-iphone-localhost',
    'Add / iPhone, from an address that no phone can open',
    '#/devices/add/jun',
    'everyday',
    { steps: { connect: 'iPhone' } },
  ),
  extra(
    'x-mac-localhost',
    'Add / Mac, from an address that no other Mac can open',
    '#/devices/add/jun',
    'everyday',
    { steps: { connect: 'Mac' } },
  ),
  extra(
    'x-davx-itself',
    'Add / DAVx5, on the phone',
    '#/devices/add/jun',
    'everyday',
    { steps: { connect: 'DAVx5' }, named: true, agent: 'android' },
  ),
  extra(
    'x-unconnected',
    'A device that never connected',
    '#/devices/jun-new',
    'unconnected-local',
  ),
  extra(
    'x-unseen',
    'A device that Home has never seen',
    '#/devices/jun-new',
    'unconnected-down',
  ),
  extra(
    'x-unconnected-paired',
    'A device that never connected, with a public server',
    '#/devices/jun-new',
    'unconnected',
  ),
  extra(
    'x-iphone-down',
    'Add / iPhone, while the link is down',
    '#/devices/add/jun',
    'down',
    { steps: { connect: 'iPhone' }, named: true },
  ),
  extra(
    'x-replaced',
    'New password not everywhere yet',
    '#/devices',
    'replaced',
  ),
  extra('x-replaced-home', 'The same on the overview', '#/', 'replaced'),
  extra(
    'x-davx-too-long',
    'Add / DAVx5, too long for a QR code',
    '#/devices/add/jun',
    'long-name',
    { steps: { connect: 'DAVx5', unfold: true } },
  ),
  extra(
    'x-again',
    'Set up again, on the iPhone',
    '#/my/devices/jun-new',
    'unconnected-local',
    { ...member, steps: 'again', named: true, agent: 'iphone' },
  ),
  extra(
    'x-my-unconnected',
    'My device that never connected',
    '#/my/devices/jun-new',
    'unconnected-local',
    member,
  ),
  extra(
    'x-my-password',
    'A member changes the password',
    '#/my/password',
    'everyday',
    member,
  ),
  extra('x-view', 'The view of a member', '#/people/jun/view', 'everyday'),
  extra(
    'x-hand-over',
    'A person who shares',
    '#/people/theo/remove',
    'shared-by-member',
  ),
  extra(
    'x-review-waiting',
    'Review waits for changes',
    '#/recovery',
    'restored-waiting',
  ),
  extra(
    'x-review-unpaired',
    'Review without a public server',
    '#/recovery',
    'restored-unpaired',
  ),
  extra(
    'x-unpair-exposed',
    'Remove a public server that somebody had access to',
    '#/server/remove',
    'everyday',
    { steps: 'exposed' },
  ),
  extra(
    'x-all-commands',
    'Backup, installation not known',
    '#/settings/backup',
    'unknown-installation',
  ),
  extra('x-no-review', 'Nothing to review', '#/recovery', 'everyday'),
  extra('x-missing', 'No such page', '#/nothing', 'everyday'),
  extra('x-gone', 'Something that was removed', '#/devices/none', 'everyday'),
  extra(
    'x-undeletable',
    'Conflicts without a day yet',
    '#/conflicts',
    'undeletable',
  ),
  extra(
    'x-undeletable-conflict',
    'A conflict that waits for the server',
    '#/conflicts/concert',
    'undeletable',
  ),
  extra(
    'x-undeletable-history',
    'A version that waits for another one',
    '#/history/filed-twice',
    'undeletable',
  ),
  extra(
    'x-refused-title',
    'Same time: refused, title',
    '#/refused/titles',
    'alike',
  ),
  extra(
    'x-refused-place',
    'Same time: refused, place',
    '#/refused/places',
    'alike',
  ),
  extra(
    'x-refused-notes',
    'Same time: refused, notes',
    '#/refused/notes',
    'alike',
  ),
  extra(
    'x-conflict-title',
    'Same time: conflict, title',
    '#/conflicts/titles',
    'alike',
  ),
  extra(
    'x-conflict-place',
    'Same time: conflict, place',
    '#/conflicts/places',
    'alike',
  ),
  extra(
    'x-conflict-notes',
    'Same time: conflict, notes',
    '#/conflicts/notes',
    'alike',
  ),
  extra(
    'x-history-title',
    'Same time: history, title',
    '#/history/titles',
    'alike',
  ),
  extra('x-settled', 'Settled conflict', '#/conflicts/concert', 'everyday'),
  extra('x-mixed-calendars', 'Several kinds: list', '#/calendars', 'mixed'),
  extra(
    'x-mixed-calendar',
    'Several kinds: calendar',
    '#/calendars/journal',
    'mixed',
  ),
  extra(
    'x-mixed-member',
    'Several kinds: my calendars',
    '#/my/calendars',
    'mixed',
    member,
  ),
  extra(
    'x-mixed-conflict',
    'Several kinds: a task',
    '#/conflicts/seeds',
    'mixed',
  ),
  extra(
    'x-mixed-history',
    'Several kinds: a note',
    '#/history/note',
    'mixed',
  ),
  extra('x-odd-home', 'Odd text: overview', '#/', 'odd'),
  extra('x-odd-devices', 'Odd text: devices', '#/devices', 'odd'),
  extra('x-odd-calendars', 'Odd text: calendars', '#/calendars', 'odd'),
  extra('x-odd-calendar', 'Odd text: calendar', '#/calendars/weekends', 'odd'),
  extra('x-odd-conflicts', 'Odd text: conflicts', '#/conflicts', 'odd'),
  extra('x-odd-conflict', 'Odd text: three versions', '#/conflicts/odd', 'odd'),
  extra('x-odd-history', 'Odd text: history', '#/history/odd', 'odd'),
];
