// Profiles are signed with the certificate that apps get at home. iOS then says who made them, and does not warn.
import type { Bytes } from '#altay/net/der.ts';
import { signData } from '#altay/net/signed-data.ts';
import type { CertificateAtHome } from './certificate-at-home.ts';

/** Returns how to sign a profile. `null` comes back when that is not possible: a profile without it works too. */
export function profileSigner(
  certificate: Pick<CertificateAtHome, 'usable'>,
  report: (error: unknown) => void,
  now: () => number = Date.now,
): (profile: string) => Bytes | null {
  return (profile) => {
    const credential = certificate.usable;
    if (credential === null) return null;
    try {
      return signData(new TextEncoder().encode(profile), credential, now());
    } catch (error) {
      report(error);
      return null;
    }
  };
}
