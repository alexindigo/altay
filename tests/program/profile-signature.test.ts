import { assert, assertEquals } from '@std/assert';
import type { Credential } from '#altay/net/certificate.ts';
import { profileSigner } from '#altay/program/profile-signature.ts';
import { authority, NAME } from './setup.ts';

const good = await authority.server({ dns: NAME });

function start(usable: Credential | null) {
  const reports: unknown[] = [];
  const sign = profileSigner({ usable }, (error) => reports.push(error));
  return { reports, sign };
}

Deno.test('a profile is signed when Home has a certificate, and goes out all the same without one', () => {
  const { sign, reports } = start(good);
  const signed = sign('<plist/>')!;
  assertEquals(signed[0], 0x30);
  assert(new TextDecoder('latin1').decode(signed).includes('<plist/>'));
  assertEquals(start(null).sign('<plist/>'), null);
  assertEquals(reports, []);
});

Deno.test('a signature that fails is reported, and the profile goes out without it', () => {
  const { sign, reports } = start({ ...good, key: 'broken' });
  assertEquals(sign('<plist/>'), null);
  assertEquals(reports.length, 1);
});
