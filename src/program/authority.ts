import type { PublicCertificateOptions } from '#altay/net/public-certificate.ts';

/** Only tests use another authority than the real one. */
export type Authority = Pick<PublicCertificateOptions, 'directories' | 'roots'>;
