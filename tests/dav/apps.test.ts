// Amendment 28: KDE does not hear of sync tokens. All other apps do.
import { assertEquals } from '@std/assert';
import { recoversFromRefusedToken } from '#altay/dav/apps.ts';
import {
  namesIn,
  partsOf,
  propfindBody,
  valueOf,
  withServer,
} from './harness.ts';
import { xml } from './samples.ts';

const KDE = 'KDE DAV groupware client';
const OTHERS = [
  'Evolution/3.56.2',
  'gnome-online-accounts/3.54.5 libsoup/3.6.5',
  'Mozilla/5.0 (X11; Linux x86_64; rv:153.0) Gecko/20100101 Thunderbird/153.9.0',
  'DAVx5/4.5.22-ose',
  'iOS/27.0 dataaccessd/1.0',
  'Mozilla/5.0 (X11; Linux x86_64) KDE',
  '',
];
const PLACES = ['/dav/calendars/anna/work/', '/dav/contacts/anna/people/'];

Deno.test('only KDE does not recover from a refused token', () => {
  const recovers = (agent: string) =>
    recoversFromRefusedToken(new Headers({ 'user-agent': agent }));
  assertEquals(recovers(KDE), false);
  // Should a version ever be added, as other apps do.
  assertEquals(recovers(`${KDE}/6.35`), false);
  for (const agent of OTHERS) assertEquals(recovers(agent), true);
  assertEquals(recoversFromRefusedToken(new Headers()), true);
});

Deno.test('sync tokens and their report are offered to all apps but KDE', async () => {
  await withServer(async ({ send }) => {
    for (const agent of [KDE, ...OTHERS]) {
      const isOffered = agent !== KDE;
      const ask = async (path: string, body: string) => {
        const headers = { depth: '0', 'user-agent': agent };
        return partsOf(await send('PROPFIND', path, { headers, body }))[0];
      };
      for (const path of PLACES) {
        const part = await ask(
          path,
          propfindBody('D:sync-token', 'S:getctag', 'D:supported-report-set'),
        );
        assertEquals(part.found.has('sync-token'), isOffered);
        assertEquals(part.other.has('sync-token'), !isOffered);
        assertEquals(valueOf(part, 'getctag')?.startsWith('urn:altay:'), true);
        const names = await ask(path, xml('D:propfind', '<D:propname/>'));
        assertEquals(names.found.has('sync-token'), isOffered);
      }
      for (const path of ['/dav/calendars/anna/', ...PLACES]) {
        const part = await ask(path, propfindBody('D:supported-report-set'));
        const reports = part.found.get('supported-report-set')!;
        assertEquals(
          JSON.stringify(reports).includes('sync-collection'),
          isOffered,
        );
        assertEquals(namesIn(part, 'supported-report-set').length > 2, true);
      }
    }
  });
});
