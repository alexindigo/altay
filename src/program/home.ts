// The role Home: calendars and contacts over HTTPS, and the web pages.
import { content } from '#altay/content/content.ts';
import { createDav } from '#altay/dav/app.ts';
import { startPublicServer } from '#altay/net/public-server.ts';
import { StoreVault } from '#altay/store/vault.ts';
import { CertificateFiles } from './certificate-files.ts';
import { kindOf, type Log } from './log.ts';
import { startPlainServer } from './plain-server.ts';
import {
  encrypted,
  logged,
  placeholder,
  unencrypted,
  withHealth,
} from './routing.ts';
import type { Settings } from './settings.ts';
import { listening } from './start-error.ts';
import { openStore, readable } from './store.ts';

export type Running = AsyncDisposable & {
  ports: { https: number; http: number };
};

/** Returns when every port is open. What is closed first is what was opened last. */
export async function startHome(
  settings: Settings,
  log: Log,
): Promise<Running> {
  await using parts = new AsyncDisposableStack();
  const store = openStore(settings, parts);
  const files = settings.https.certificate === ''
    ? null
    : parts.use(new CertificateFiles(settings.https, log));
  if (files === null) log.warning('no-certificate');
  const dav = await createDav({
    vault: new StoreVault(store, content),
    content,
    mayCreate: true,
  });
  const report = (error: unknown) => log.error('request-failed', kindOf(error));
  const { https, http } = settings;
  const apps = parts.adopt(
    await listening('https.port', https.port, () =>
      startPublicServer({
        hostname: https.bind,
        port: https.port,
        credential: files?.credential ?? null,
        handler: logged(encrypted(dav, placeholder), log),
        report,
      })),
    (server) => server.close(),
  );
  files?.watch((credential) => apps.setCredential(credential));
  const pages = parts.use(
    await startPlainServer({
      hostname: http.bind,
      port: http.port,
      handler: logged(
        withHealth(() => readable(store), unencrypted(placeholder), report),
        log,
      ),
      report,
    }),
  );
  const ports = { https: apps.port, http: pages.port };
  const running = parts.move();
  return { ports, [Symbol.asyncDispose]: () => running.disposeAsync() };
}
