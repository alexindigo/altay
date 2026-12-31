import { assert, assertEquals } from '@std/assert';
import { generateKeyPairSync } from 'node:crypto';
import type { Credential } from '#altay/net/certificate.ts';
import type { Unusable } from '#altay/program/certificate-at-home.ts';
import type { Details } from '#altay/program/log.ts';
import { profileSigner } from '#altay/program/profile-signature.ts';
import { DAY, issue } from '../net/acme/fake-ca.ts';
import { authority, NAME } from './setup.ts';

const good = await authority.server({ dns: NAME });

/** What Home has can change while it runs. */
function start(credential: Credential | null, unusable: Unusable | null) {
  const reports: Details[] = [];
  const certificate = { credential, unusable, verifiedUntil: 7 };
  const sign = profileSigner(certificate, (why) => reports.push(why));
  return { reports, sign, certificate };
}

Deno.test('a profile is signed when Home has a certificate, and goes out all the same without one', () => {
  const { sign, reports } = start(good, null);
  const { file, verifiedUntil } = sign('<plist/>')!;
  assertEquals([file[0], verifiedUntil], [0x30, 7]);
  assert(new TextDecoder('latin1').decode(file).includes('<plist/>'));
  assertEquals(reports, []);
  const none = start(null, 'no-certificate');
  assertEquals(none.sign('<plist/>'), null);
  assertEquals(none.reports, [{ reason: 'no-certificate' }]);
});

Deno.test('why there is no signature is said once, and again when it is something else', async () => {
  const { sign, reports, certificate } = start(good, 'other-name');
  const say = () => {
    assertEquals([sign('<plist/>'), sign('<plist/>')], [null, null]);
    return reports.splice(0);
  };
  assertEquals(say(), [{ reason: 'other-name' }]);
  assertEquals(say(), []);
  certificate.unusable = 'expired';
  assertEquals(say(), [{ reason: 'expired' }]);
  // Somebody has put another one there, and it did not help.
  certificate.credential = await authority.server({ dns: NAME });
  assertEquals(say(), [{ reason: 'expired' }]);
  certificate.unusable = null;
  assert(sign('<plist/>') !== null);
  assertEquals(reports, []);
  certificate.unusable = 'expired';
  assertEquals(say(), [{ reason: 'expired' }]);
});

Deno.test('a signature that fails is reported with its reason, and the profile goes out without it', async () => {
  const broken = start({ ...good, key: 'broken' }, null);
  assertEquals(broken.sign('<plist/>'), null);
  assertEquals(broken.reports.map(({ reason }) => reason), ['failed']);
  assert(!JSON.stringify(broken.reports).includes('broken'));

  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const cert = await issue({
    subject: NAME,
    dns: NAME,
    issuer: 'fake root',
    issuerKey: authority.key,
    spki: publicKey.export({ type: 'spki', format: 'der' }),
    from: Date.now() - DAY,
    to: Date.now() + DAY,
  });
  const key = String(privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const unknown = start({ cert, key }, null);
  assertEquals(unknown.sign('<plist/>'), null);
  assertEquals(unknown.reports, [{ reason: 'key-kind' }]);
});
