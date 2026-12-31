// Certificate files as certbot, acme.sh, lego, Caddy and Traefik write them, made by OpenSSL. A whole Home serves apps
// with each of them and signs the profile, and OpenSSL checks both.
//   deno task test:pages
import { assert, assertEquals } from '@std/assert';
import { browserAt, PASSWORD, setUp } from '../household.ts';
import { HomeFolder, NAME } from '../setup.ts';
import { openSigned } from './openssl.ts';

const RSA = (bits: number) => `openssl genrsa ${bits}`;
const EC = (curve: string) =>
  `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:${curve}`;
const AS_IT_IS = 'cat';
const PKCS1 = 'openssl rsa -traditional';
const SEC1 = 'openssl ec';

/** The kind of key, how it is written into the file, and the digest that belongs to it. */
const kinds: [name: string, make: string, write: string, digest: string][] = [
  ['P-256, PRIVATE KEY', EC('P-256'), AS_IT_IS, 'sha256'],
  ['P-256, EC PRIVATE KEY', EC('P-256'), SEC1, 'sha256'],
  ['P-384, PRIVATE KEY', EC('P-384'), AS_IT_IS, 'sha384'],
  ['P-384, EC PRIVATE KEY', EC('P-384'), SEC1, 'sha384'],
  ['P-521, EC PRIVATE KEY', EC('P-521'), SEC1, 'sha512'],
  ['RSA 2048, PRIVATE KEY', RSA(2048), AS_IT_IS, 'sha256'],
  ['RSA 2048, RSA PRIVATE KEY', RSA(2048), PKCS1, 'sha256'],
  ['RSA 3072, RSA PRIVATE KEY', RSA(3072), PKCS1, 'sha256'],
  ['RSA 4096, PRIVATE KEY', RSA(4096), AS_IT_IS, 'sha256'],
  ['RSA 4096, RSA PRIVATE KEY', RSA(4096), PKCS1, 'sha256'],
];

async function shell(command: string, cwd: string): Promise<string> {
  const { code, stdout, stderr } = await new Deno.Command('bash', {
    args: ['-euo', 'pipefail', '-c', command],
    cwd,
  }).output();
  assertEquals(code, 0, new TextDecoder().decode(stderr));
  return new TextDecoder().decode(stdout);
}

/** An RSA root, and an authority with P-384 between it and the server, as Let's Encrypt has them. */
const makeAuthority = `
  ${RSA(4096)} > root.key
  openssl req -x509 -new -key root.key -subj "/CN=Test root" -days 30 -out root.pem
  ${EC('P-384')} > middle.key
  printf 'basicConstraints=critical,CA:TRUE\n' > middle.ext
  openssl req -new -key middle.key -subj "/CN=Test middle" |
    openssl x509 -req -CA root.pem -CAkey root.key -sha256 -days 30 -extfile middle.ext -out middle.pem
  printf 'subjectAltName=DNS:${NAME},IP:127.0.0.1\n' > server.ext`;

/** `-text`: some programs also write what is in the certificate. */
const makeFiles = (make: string, write: string) => `
  ${make} > made.key
  ${write} < made.key > key.pem
  openssl req -new -key made.key -subj "/CN=${NAME}" |
    openssl x509 -req -CA middle.pem -CAkey middle.key -sha384 -days 20 -extfile server.ext -text > chain.pem
  cat middle.pem >> chain.pem`;

Deno.test('each kind of certificate files serves apps and signs profiles', async (t) => {
  const dir = await Deno.makeTempDir();
  try {
    await shell(makeAuthority, dir);
    const root = await Deno.readTextFile(`${dir}/root.pem`);
    for (const [name, make, write, digest] of kinds) {
      await t.step(name, async () => {
        await shell(makeFiles(make, write), dir);
        await using folder = new HomeFolder();
        folder.environment.ALTAY_HTTPS_CERTIFICATE = `${dir}/chain.pem`;
        folder.environment.ALTAY_HTTPS_KEY = `${dir}/key.pem`;
        const lines = await folder.run(async (home) => {
          const at = `${NAME}:${home.ports.https}`;
          const page = await shell(
            `curl -sS --max-time 20 --cacert root.pem --resolve ${at}:127.0.0.1 https://${at}/`,
            dir,
          );
          assert(page.startsWith('<!doctype html>'));
          await setUp(home);
          const browser = browserAt(home);
          const { person } = await browser.signIn('anna', PASSWORD);
          const { profile } = await browser.call('POST /devices', {
            body: { person: person.id, kind: 'iphone' },
          });
          assertEquals(profile!.signed, true);
          const answer = await fetch(
            `http://127.0.0.1:${home.ports.http}${profile!.path}`,
          );
          const signed = await answer.bytes();
          const text = await openSigned(signed, root);
          assert(text.includes('com.apple.caldav.account'));
          await Deno.writeFile(`${dir}/signed`, signed);
          const parts = await shell(
            'openssl cms -cmsout -print -noout -inform DER -in signed',
            dir,
          );
          const used = /digestAlgorithms:\s+algorithm: (\w+)/.exec(parts)?.[1];
          assertEquals(used, digest);
        });
        assertEquals(
          lines.filter((line) => line.includes('profile-not-signed')),
          [],
        );
      });
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
