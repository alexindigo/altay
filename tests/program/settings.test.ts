import { assertEquals, assertRejects, assertThrows } from '@std/assert';
import {
  loadSettings,
  readSettings,
  type Settings,
  SettingsError,
} from '#altay/program/settings.ts';

const defaults = await Deno.readTextFile(
  new URL('../../defaults/altay.toml', import.meta.url),
);

function read(
  file: string | null,
  environment: Record<string, string> = {},
): Settings {
  return readSettings({ defaults, file, environment });
}

function problemsOf(...input: Parameters<typeof read>): string[] {
  return assertThrows(() => read(...input), SettingsError).problems;
}

Deno.test('the defaults are complete', () => {
  assertEquals(read(null), {
    role: 'home',
    data: 'data',
    name: '',
    installation: '',
    https: { bind: '0.0.0.0', port: 443, certificate: '', key: '' },
    http: { bind: '0.0.0.0', port: 80 },
    link: { bind: '0.0.0.0', port: 8443, notify: 'stream' },
    log: { level: 'info' },
  });
});

Deno.test('the file changes single values, and the environment wins', () => {
  const settings = read('[https]\nport = 8443\nbind = "::"\n', {
    ALTAY_HTTPS_PORT: '9443',
    ALTAY_CONFIG: 'x',
    OTHER: 'y',
  });
  assertEquals([settings.https.bind, settings.https.port], ['::', 9443]);
  assertEquals(settings.http.port, 80);
});

Deno.test('everything that is wrong is listed, without the values', () => {
  assertEquals(
    problemsOf('rolle = "home"\n[http]\nport = "80"\n', {
      ALTAY_ROLE: 'server',
      ALTAY_NAME: 'https://Example.org',
      ALTAY_HTTPS: 'x',
      ALTAY_LINK_PORT: '70000',
      ALTAY_DATA: '',
    }),
    [
      'altay.toml: there is no setting rolle',
      'there is no setting ALTAY_HTTPS',
      'role (ALTAY_ROLE) must be one of: home, facade',
      'data (ALTAY_DATA) must not be empty',
      'name (ALTAY_NAME) must be a name such as sync.example.com, in lower case',
      'http.port (ALTAY_HTTP_PORT) must be a number from 0 to 65535',
      'link.port (ALTAY_LINK_PORT) must be a number from 0 to 65535',
    ],
  );
});

Deno.test('a missing default is a mistake, not a guess', () => {
  const { problems } = assertThrows(
    () => readSettings({ defaults: '', file: null, environment: {} }),
    SettingsError,
  );
  assertEquals(problems.length, 14);
  assertEquals(problems[0], 'role (ALTAY_ROLE) is missing');
});

Deno.test('settings that do not fit together are refused', () => {
  assertEquals(problemsOf(null, { ALTAY_HTTPS_KEY: 'k' }), [
    'https.certificate and https.key belong together',
  ]);
  const files = { ALTAY_HTTPS_KEY: 'k', ALTAY_HTTPS_CERTIFICATE: 'c' };
  assertEquals(problemsOf(null, { ...files, ALTAY_ROLE: 'facade' }), [
    'a Facade gets its certificate itself: no https.certificate',
    'a Facade needs its public name (ALTAY_NAME)',
  ]);
});

Deno.test('a file that the operator names has to be there', async () => {
  const dir = await Deno.makeTempDir();
  try {
    const path = `${dir}/mine.toml`;
    const load = () => loadSettings({ ALTAY_CONFIG: path });
    await assertRejects(load, SettingsError, 'ALTAY_CONFIG');
    await Deno.writeTextFile(path, 'name = "sync.example.org"\n');
    assertEquals((await load()).name, 'sync.example.org');
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test('the installation is one that Altay knows, or not known', () => {
  const installed = (value: string) =>
    read(null, { ALTAY_INSTALLATION: value });
  assertEquals(installed('compose').installation, 'compose');
  assertEquals(installed('').installation, '');
  assertEquals(problemsOf(null, { ALTAY_INSTALLATION: 'snap' }), [
    'installation (ALTAY_INSTALLATION) must be one of: compose, docker, service',
  ]);
});

Deno.test('Home is told of news over a stream, or only checks', () => {
  const told = (value: string) => read(null, { ALTAY_LINK_NOTIFY: value });
  assertEquals(told('poll').link.notify, 'poll');
  assertEquals(problemsOf(null, { ALTAY_LINK_NOTIFY: 'push' }), [
    'link.notify (ALTAY_LINK_NOTIFY) must be one of: stream, poll',
  ]);
});
