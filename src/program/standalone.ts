// What the pages see of a public server and a certificate while Home has no Facade.
import type { Exchange, PublicServer } from '#altay/admin/ports.ts';
import { LinkFailure } from '#altay/net/link-error.ts';
import { type CertificateFiles, validUntil } from './certificate-files.ts';

export function withoutFacade(files: CertificateFiles | null): PublicServer {
  return {
    link: () => null,
    certificate: () =>
      files === null ? { state: 'none' } : {
        state: 'ready',
        validUntil: validUntil(files.credential),
        source: 'files',
      },
    pair: () => Promise.reject(new LinkFailure('unreachable')),
    unpair: () => Promise.resolve(),
  };
}

export const noExchange: Exchange = {
  found: () => ({
    waiting: false,
    unrecoverable: [],
    lostDevices: 0,
    differences: [],
  }),
  acceptLoss: () => Promise.resolve(),
  forget: () => {},
};
