// The role Home: calendars and contacts over HTTPS, and the web pages.
import metadata from '../../deno.json' with { type: 'json' };
import { Administration } from '#altay/admin/administration.ts';
import { createApi } from '#altay/admin/app.ts';
import { createHandover } from '#altay/admin/handover.ts';
import { content } from '#altay/content/content.ts';
import { createDav } from '#altay/dav/app.ts';
import { startCleanUp } from '#altay/link/clean-up.ts';
import { revokeCertificate } from '#altay/net/acme/revoke.ts';
import { DIRECTORIES } from '#altay/net/public-certificate.ts';
import { startPublicServer } from '#altay/net/public-server.ts';
import { replaceKey } from '#altay/store/admin/collections.ts';
import { StoredHomeCertificate } from '#altay/store/link/keep.ts';
import { StoreVault } from '#altay/store/vault.ts';
import type { Authority, Names } from './authority.ts';
import { CertificateAtHome } from './certificate-at-home.ts';
import { CertificateFiles } from './certificate-files.ts';
import { Itself } from './itself.ts';
import { KeyChange } from './key-change.ts';
import { LinkAtHome } from './link-at-home.ts';
import { kindOf, type Log } from './log.ts';
import { startPlainServer } from './plain-server.ts';
import {
  encrypted,
  forBrowsers,
  logged,
  unencrypted,
  withHealth,
} from './routing.ts';
import type { Settings } from './settings.ts';
import { listening } from './start-error.ts';
import { openPages } from './web-pages.ts';
import { profileSigner } from './profile-signature.ts';
import { openStore, readable } from './store.ts';

export type Running = AsyncDisposable & {
  ports: { https: number; http: number; link?: number };
};

/** Returns when every port is open. What is closed first is what was opened last. */
export async function startHome(
  settings: Settings,
  log: Log,
  { directories = DIRECTORIES, roots, lookup }: Authority & Names = {},
): Promise<Running> {
  await using parts = new AsyncDisposableStack();
  const store = openStore(settings, parts);
  const files = settings.https.certificate === ''
    ? null
    : parts.use(new CertificateFiles(settings.https, log));
  const dav = await createDav({
    vault: new StoreVault(store, content, {
      onWithoutProperties: () => log.warning('collection-without-properties'),
    }),
    content,
    mayCreate: true,
  });
  const { name, https, http } = settings;
  const stored = new StoredHomeCertificate(store);
  const keys = parts.use(
    new KeyChange({
      stored,
      replaceKey: (id) => replaceKey(store, id),
      revoke: ({ cert, key }, signal) =>
        revokeCertificate({
          directory: directories.production,
          roots,
          chain: cert,
          key,
          signal,
        }),
      log,
    }),
  );
  const certificate = new CertificateAtHome({
    stored,
    files,
    name,
    ...roots && { roots: () => roots },
    report: (error) => log.error('authorities-unknown', kindOf(error)),
    onReplaced: () => keys.wake(),
  });
  if (certificate.credential === null) log.warning('no-certificate');
  const itself = new Itself(lookup);
  const link = parts.use(
    new LinkAtHome({
      store,
      certificate,
      log,
      publicName: name,
      notify: settings.link.notify,
      isHere: (address) => itself.isAt(address),
      lookup,
      onUnpaired: () => keys.wake(),
    }),
  );
  const cleanUp = parts.adopt(
    startCleanUp(store, {
      report: (error) => log.error('clean-up-failed', kindOf(error)),
    }),
    (one) => one.close(),
  );
  const home = parts.adopt(
    await Administration.open({
      store,
      server: link,
      exchange: link,
      address: name === '' ? null : { name, port: https.port },
      version: metadata.version,
      installation: settings.installation || null,
      cleanUp: () => cleanUp.now(),
      sign: profileSigner(
        certificate,
        (error) => log.error('profile-not-signed', kindOf(error)),
        store.clock,
      ),
    }),
    (one) => one.close(),
  );
  const web = forBrowsers(
    await createApi(home),
    createHandover({ profiles: home.profiles, clock: store.clock }),
    await openPages(),
  );
  const report = (error: unknown) => log.error('request-failed', kindOf(error));
  const apps = parts.adopt(
    await listening('https.port', https.port, () =>
      startPublicServer({
        hostname: https.bind,
        port: https.port,
        credential: certificate.credential,
        handler: logged(encrypted(dav, web), log),
        report,
      })),
    (server) => server.close(),
  );
  certificate.onChange((credential) => apps.setCredential(credential));
  const plain = parts.use(
    await startPlainServer({
      hostname: http.bind,
      port: http.port,
      handler: logged(
        itself.watching(
          withHealth(() => readable(store), unencrypted(web), report),
        ),
        log,
      ),
      report,
    }),
  );
  itself.port = plain.port;
  const ports = { https: apps.port, http: plain.port };
  keys.start();
  await link.start();
  // Whoever can read the log owns this machine, and may make the first admin.
  if (home.setupCode !== null) log.always('setup', { code: home.setupCode });
  const running = parts.move();
  return { ports, [Symbol.asyncDispose]: () => running.disposeAsync() };
}
