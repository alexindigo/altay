// What the log of the Facade says when it could not get a new certificate.
import { certificateReason } from '#altay/net/certificate-reason.ts';
import type { CertificateFailure } from '#altay/net/public-certificate.ts';
import { type Details, kindOf, localTime } from './log.ts';

/** `validUntil` is there when an older certificate still works, and until when. */
export function certificateFailure(
  { code, validUntil, cause }: CertificateFailure,
): Details {
  const reason = certificateReason(code);
  return {
    // Of something unexpected, the kind of the error says more than `internal`.
    ...(cause === undefined ? { error: code } : kindOf(cause)),
    ...(reason === null ? {} : { reason }),
    ...(validUntil === null
      ? {}
      : { validUntil: localTime(new Date(validUntil)) }),
  };
}
