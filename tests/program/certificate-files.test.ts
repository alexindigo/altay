import { assert, assertEquals, assertThrows } from '@std/assert';
import { generateKeyPairSync } from 'node:crypto';
import type { Credential } from '#altay/net/certificate.ts';
import { createAuthority, DAY, issue } from '../net/acme/fake-ca.ts';
import {
  CertificateFiles,
  type CertificatePaths,
  validUntil,
} from '#altay/program/certificate-files.ts';
import { createLog } from '#altay/program/log.ts';
import { StartError } from '#altay/program/start-error.ts';
import { authority, NAME, pair } from './setup.ts';

function withFiles(
  work: (paths: CertificatePaths, lines: string[]) => void,
): void {
  const dir = Deno.makeTempDirSync();
  const paths = { certificate: `${dir}/chain.pem`, key: `${dir}/key.pem` };
  Deno.writeTextFileSync(paths.certificate, pair.cert);
  Deno.writeTextFileSync(paths.key, pair.key);
  try {
    work(paths, []);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
}

const events = (lines: string[]) => lines.map((line) => line.split(' ')[2]);

Deno.test('a renewed certificate is used once both files are there', async () => {
  const next = await authority.server({ ip: [127, 0, 0, 1] });
  withFiles((paths, lines) => {
    const log = createLog('info', (line) => lines.push(line));
    using files = new CertificateFiles(paths, log);
    assertEquals(files.credential, pair);
    assertEquals(files.reread(), null);
    Deno.writeTextFileSync(paths.certificate, next.cert);
    assertEquals(files.reread(), null);
    assertEquals(files.credential, pair);
    Deno.writeTextFileSync(paths.key, next.key);
    assertEquals(files.reread(), { cert: next.cert, key: next.key });
    assertEquals(files.credential.cert, next.cert);
    assertEquals(events(lines), ['certificate-files-not-used']);
  });
});

Deno.test('files that cannot be used stop the start', () => {
  withFiles((paths, lines) => {
    const log = createLog('info', (line) => lines.push(line));
    const open = () => new CertificateFiles(paths, log);
    Deno.writeTextFileSync(paths.key, pair.cert);
    assertThrows(open, StartError, 'PEM');
    Deno.removeSync(paths.key);
    assertThrows(open, StartError, 'cannot be read');
  });
});

Deno.test('an expired certificate is still served, with a warning', () => {
  withFiles((paths, lines) => {
    const log = createLog('info', (line) => lines.push(line));
    const later = Date.UTC(2200, 0, 1);
    using files = new CertificateFiles(paths, log, () => later);
    assertEquals(files.credential, pair);
    assertEquals(events(lines), ['certificate-expired']);
  });
});

Deno.test('the warning is about the files that are there now', async () => {
  const [old, next] = [Date.UTC(2020, 0, 1), Date.now()];
  const ended = await (await createAuthority(old - 20 * 365 * DAY))
    .server({ ip: [127, 0, 0, 1] });
  assert(validUntil(ended) < next);
  withFiles((paths, lines) => {
    const log = createLog('info', (line) => lines.push(line));
    const put = ({ cert, key }: Credential) => {
      Deno.writeTextFileSync(paths.certificate, cert);
      Deno.writeTextFileSync(paths.key, key);
    };
    using files = new CertificateFiles(paths, log);
    put(ended);
    assertEquals(files.reread(), ended);
    assertEquals(events(lines), ['certificate-expired']);
    put(pair);
    assertEquals(files.reread(), pair);
    assertEquals(events(lines), ['certificate-expired']);
  });
});

Deno.test('a chain that is not whole is not taken', () => {
  withFiles((paths, lines) => {
    const log = createLog('info', (line) => lines.push(line));
    using files = new CertificateFiles(paths, log);
    const cut = pair.cert.slice(0, pair.cert.length / 2);
    const wrong = pair.cert.replace(/\nMII.{20}/, '\nAAAA');
    for (const more of [cut, wrong]) {
      Deno.writeTextFileSync(paths.certificate, `${pair.cert}\n${more}`);
      assertEquals(files.reread(), null);
      assertEquals(files.credential, pair);
      assertEquals(events(lines.splice(0)), ['certificate-files-not-used']);
    }
    // Some programs write what is in it before each certificate.
    const chain =
      `Certificate:\n  Data:\n${pair.cert}\n# root\n${authority.root}`;
    Deno.writeTextFileSync(paths.certificate, chain);
    assertEquals(files.reread()?.cert, pair.cert + authority.root);
    Deno.writeTextFileSync(paths.certificate, 'Certificate:\n');
    assertEquals(files.reread(), null);
  });
});

Deno.test('files that HTTPS does not work with are not taken, also at a renewal', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 1024,
  });
  const cert = await issue({
    subject: NAME,
    dns: NAME,
    issuer: 'fake root',
    issuerKey: authority.key,
    spki: publicKey.export({ type: 'spki', format: 'der' }),
    from: Date.now() - DAY,
    to: Date.now() + DAY,
  });
  withFiles((paths, lines) => {
    const log = createLog('info', (line) => lines.push(line));
    using files = new CertificateFiles(paths, log);
    Deno.writeTextFileSync(paths.certificate, cert);
    const key = privateKey.export({ type: 'pkcs8', format: 'pem' });
    Deno.writeTextFileSync(paths.key, String(key));
    assertEquals(files.reread(), null);
    assertEquals(files.credential, pair);
    assertEquals(events(lines), ['certificate-files-not-used']);
    assertThrows(
      () => new CertificateFiles(paths, log),
      StartError,
      '2048 bits',
    );
  });
});
