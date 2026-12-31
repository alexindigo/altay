// Profiles are signed with the certificate that apps get at home. iOS then says who made them, and does not warn.
import type { SignedProfile } from '#altay/admin/profile.ts';
import { signData, UnknownKeyKind } from '#altay/net/signed-data.ts';
import type { CertificateAtHome, Unusable } from './certificate-at-home.ts';
import { type Details, kindOf } from './log.ts';

/**
 * Returns how to sign a profile. `null` comes back when that is not possible: a profile without it works too. `report`
 * hears why, once for each certificate and reason, until it works again.
 */
export function profileSigner(
  certificate: Pick<
    CertificateAtHome,
    'credential' | 'unusable' | 'verifiedUntil'
  >,
  report: (why: Details) => void,
  now: () => number = Date.now,
): (profile: string) => SignedProfile | null {
  let reported = '';
  const fail = (why: Details, cert = '') => {
    const news = JSON.stringify([why, cert]);
    if (news !== reported) report(why);
    reported = news;
    return null;
  };
  return (profile) => {
    const { credential, unusable } = certificate;
    if (credential === null || unusable !== null) {
      const reason: Unusable = unusable ?? 'no-certificate';
      return fail({ reason }, credential?.cert);
    }
    try {
      const bytes = new TextEncoder().encode(profile);
      const file = signData(bytes, credential, now());
      reported = '';
      return { file, verifiedUntil: certificate.verifiedUntil };
    } catch (error) {
      return fail(reasonOf(error), credential.cert);
    }
  };
}

function reasonOf(error: unknown): Details {
  return error instanceof UnknownKeyKind
    ? { reason: 'key-kind' }
    : { reason: 'failed', ...kindOf(error) };
}
