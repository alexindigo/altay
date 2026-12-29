import type { LookupFunction } from 'node:net';
import type { PublicCertificateOptions } from '#altay/net/public-certificate.ts';

/** Only tests use another authority than the real one. */
export type Authority = Pick<PublicCertificateOptions, 'directories' | 'roots'>;

/** Only tests find names in another way than the system. */
export type Names = { lookup?: LookupFunction };
