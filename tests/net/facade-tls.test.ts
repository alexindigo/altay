// Everything of this folder together: a key from Home, a certificate from the (fake) authority, and the
// same certificate served by the Facade and by Home.
import { assertEquals } from '@std/assert';
import {
  decodePairingCode,
  encodePairingCode,
} from '#altay/net/pairing-code.ts';
import { homeCredential } from '#altay/net/home-certificate.ts';
import { enroll } from '#altay/net/link-client.ts';
import { startPublicServer } from '#altay/net/public-server.ts';
import { withCertificate } from './acme/certificate-fixture.ts';
import { offlineTest } from './acme/fake-ca.ts';
import { emptyState, HOME, withLink } from './link-fixture.ts';

offlineTest('Home and Facade serve one certificate for one name', async () => {
  await withCertificate(async ({ certificate, request, ca }) => {
    await withLink({
      handlers: {
        putTls: (wanted) => {
          certificate.put(wanted);
          return {};
        },
        getTls: () => certificate.status(),
      },
    }, async (link) => {
      const secret = link.pairing.createSecret();
      const code = decodePairingCode(
        encodePairingCode({ ...link.peer, secret }),
      )!;
      await enroll(code, link.home, HOME);
      const home = link.client();
      await home.hello(emptyState());
      await home.call('putTls', request);
      assertEquals((await home.call('getTls', {})).state, 'pending');
      await certificate.step();
      const status = await home.call('getTls', {});
      assertEquals(status.state, 'ready');

      for (
        const credential of [
          certificate.credential(),
          homeCredential(status, [request.key]),
        ]
      ) {
        const server = await startPublicServer({
          hostname: '127.0.0.1',
          port: 0,
          credential,
          handler: () => new Response('ok'),
        });
        const { connect } = await import('node:tls');
        // The name and the chain are checked as an app would.
        const authorized = await new Promise((resolve, reject) => {
          const socket = connect({
            host: '127.0.0.1',
            port: server.port,
            servername: request.name,
            ca: ca.roots,
          });
          socket.once('secureConnect', () => {
            resolve(socket.authorized);
            socket.destroy();
          });
          socket.once('error', reject);
        });
        assertEquals(authorized, true);
        await server.close();
      }
    });
  }, Date.now()); // Real TLS checks the dates by the real clock.
});
