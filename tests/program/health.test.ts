import { assertEquals } from '@std/assert';
import { isHealthy, localUrl } from '#altay/program/health.ts';
import { withHealth } from '#altay/program/routing.ts';
import { HomeFolder } from './setup.ts';

Deno.test('the address for this machine follows from where Altay listens', () => {
  const urls = ['0.0.0.0', '::', '192.0.2.7', '2001:db8::7'].map((bind) =>
    localUrl({ bind, port: 80 })
  );
  assertEquals(urls, [
    'http://127.0.0.1:80/health',
    'http://[::1]:80/health',
    'http://192.0.2.7:80/health',
    'http://[2001:db8::7]:80/health',
  ]);
});

Deno.test('a running Home is healthy, a stopped one is not', async () => {
  await using folder = new HomeFolder();
  let port = 0;
  await folder.run(async ({ ports }) => {
    port = ports.http;
    assertEquals(await isHealthy({ bind: '127.0.0.1', port }), true);
  });
  assertEquals(await isHealthy({ bind: '127.0.0.1', port }), false);
});

Deno.test('a database that does not answer is not healthy', async () => {
  const reports: unknown[] = [];
  const problem = new Error('broken');
  const handler = withHealth(
    () => Promise.reject(problem),
    () => new Response('other'),
    (error) => reports.push(error),
  );
  const ask = (path: string) =>
    handler(new Request(`http://altay${path}`), { remoteAddress: undefined });
  assertEquals((await ask('/health')).status, 503);
  assertEquals(reports, [problem]);
  assertEquals(await (await ask('/healthy')).text(), 'other');
});
