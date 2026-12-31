// The role Facade: calendars and contacts for apps on the internet, and the port where Home connects.
import { content } from '#altay/content/content.ts';
import { createDav } from '#altay/dav/app.ts';
import { startCleanUp } from '#altay/link/clean-up.ts';
import { FacadeLink } from '#altay/link/facade.ts';
import { pinOfCertificate } from '#altay/net/certificate.ts';
import { Challenges } from '#altay/net/challenge-server.ts';
import { LinkPresence } from '#altay/net/link-presence.ts';
import { startLinkServer } from '#altay/net/link-server.ts';
import { encodePairingCode } from '#altay/net/pairing-code.ts';
import { Pairing } from '#altay/net/pairing.ts';
import { PublicCertificate } from '#altay/net/public-certificate.ts';
import {
  type PublicServer,
  startPublicServer,
} from '#altay/net/public-server.ts';
import {
  linkCredential,
  StoredCertificate,
  StoredPairing,
} from '#altay/store/link/keep.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { readNode } from '#altay/store/log.ts';
import { StoreVault } from '#altay/store/vault.ts';
import type { Authority } from './authority.ts';
import { certificateFailure } from './certificate-failure.ts';
import type { Running } from './home.ts';
import { logPresence } from './link-log.ts';
import { kindOf, type Log } from './log.ts';
import { startPlainServer } from './plain-server.ts';
import { encrypted, forThisMachine, logged, nothing } from './routing.ts';
import type { Settings } from './settings.ts';
import { listening } from './start-error.ts';
import { openStore, readable } from './store.ts';

/** Returns when every port is open. What is closed first is what was opened last. */
export async function startFacade(
  settings: Settings,
  log: Log,
  authority: Authority = {},
): Promise<Running> {
  await using parts = new AsyncDisposableStack();
  const { https, http, link, name } = settings;
  const store = openStore(settings, parts);
  const report = (error: unknown) => log.error('request-failed', kindOf(error));
  parts.adopt(
    startCleanUp(store, {
      report: (error) => log.error('clean-up-failed', kindOf(error)),
    }),
    (one) => one.close(),
  );

  const challenges = new Challenges();
  const plain = parts.use(
    await startPlainServer({
      hostname: http.bind,
      port: http.port,
      handler: forThisMachine(
        http.bind,
        () => readable(store),
        (request) => challenges.answer(request),
        report,
      ),
      report,
    }),
  );

  let apps: PublicServer | null = null;
  const certificate = parts.adopt(
    new PublicCertificate({
      store: new StoredCertificate(store),
      challenges,
      onChange: (credential) => {
        apps?.setCredential(credential);
        log.info('certificate-ready');
      },
      onFailure: (failure) =>
        log.error('certificate-failed', certificateFailure(failure)),
      report: (error) => log.error('certificate-failed', kindOf(error)),
      ...authority,
    }),
    (one) => one.close(),
  );
  const dav = await createDav({
    vault: new StoreVault(store, content, {
      onWithoutProperties: () => log.warning('collection-without-properties'),
    }),
    content,
    mayCreate: false,
  });
  apps = parts.adopt(
    await listening('https.port', https.port, () =>
      startPublicServer({
        hostname: https.bind,
        port: https.port,
        credential: certificate.credential(),
        handler: logged(encrypted(dav, nothing), log),
        report,
      })),
    (server) => server.close(),
  );

  const credential = await linkCredential(store);
  const pairing = new Pairing(
    new StoredPairing(store),
    store.look((db) => readNode(db).node),
    Date.now,
    () => log.info('paired'),
  );
  const presence = parts.adopt(
    new LinkPresence((change) => logPresence(log, change)),
    (one) => one.close(),
  );
  const exchange = parts.adopt(
    new FacadeLink(new LinkStore(store)),
    (one) => one.close(),
  );
  const forHome = parts.adopt(
    await listening('link.port', link.port, () =>
      startLinkServer({
        hostname: link.bind,
        port: link.port,
        credential,
        pairing,
        handlers: presence.watch({
          ...exchange.handlers,
          getTls: () => certificate.status(),
          putTls: (request) => {
            certificate.put(request);
            return {};
          },
        }),
        listen: exchange.listen,
        report: (call, error) =>
          log.error('link-failed', { call, ...kindOf(error) }),
      })),
    (server) => server.close(),
  );
  certificate.start();

  // Whoever can read the log owns this server, and may pair it.
  if (pairing.peer() === null) {
    const code = encodePairingCode({
      name, // Only shown. It cannot say where this server is: at home it leads to Home.
      port: forHome.port,
      pin: pinOfCertificate(credential.cert),
      secret: pairing.createSecret(),
    });
    log.always('pairing', { code });
  }
  const ports = { https: apps.port, http: plain.port, link: forHome.port };
  const running = parts.move();
  return { ports, [Symbol.asyncDispose]: () => running.disposeAsync() };
}
