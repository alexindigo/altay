// The certificate that the operator gives Home as files. Programs that renew certificates replace the files
// while Altay runs, so they are read again from time to time.
import { createPrivateKey, X509Certificate } from 'node:crypto';
import type { Credential } from '#altay/net/certificate.ts';
import type { Log } from './log.ts';
import { StartError } from './start-error.ts';

export type CertificatePaths = { certificate: string; key: string };

export const REREAD_MS = 10 * 60_000;

export type Problem = 'unreadable' | 'not-a-pair';

const HELP: Record<Problem, string> = {
  'unreadable':
    'The certificate files cannot be read. Check ALTAY_HTTPS_CERTIFICATE and ALTAY_HTTPS_KEY and who may read the files.',
  'not-a-pair':
    'The certificate files are not a certificate and its private key, as PEM files without a password.',
};

/** Both files, only if they belong together. While they are being replaced they may not. */
export function readPair(paths: CertificatePaths): Credential | Problem {
  let cert: string;
  let key: string;
  try {
    cert = Deno.readTextFileSync(paths.certificate);
    key = Deno.readTextFileSync(paths.key);
  } catch {
    return 'unreadable';
  }
  try {
    const own = new X509Certificate(cert);
    if (!own.checkPrivateKey(createPrivateKey(key))) return 'not-a-pair';
    return isWholeChain(cert) ? { cert, key } : 'not-a-pair';
  } catch {
    return 'not-a-pair';
  }
}

/** The server says nothing about a broken certificate further down, but phones would refuse the chain. */
function isWholeChain(cert: string): boolean {
  const begun = cert.split('-----BEGIN CERTIFICATE-----').slice(1);
  return begun.every((rest) => {
    const [body, ...more] = rest.split('-----END CERTIFICATE-----');
    if (more.length !== 1) return false;
    try {
      new X509Certificate(
        `-----BEGIN CERTIFICATE-----${body}-----END CERTIFICATE-----\n`,
      );
      return true;
    } catch {
      return false;
    }
  });
}

export function validUntil({ cert }: Credential): number {
  return Date.parse(new X509Certificate(cert).validTo);
}

export class CertificateFiles implements Disposable {
  #current: Credential;
  #timer: ReturnType<typeof setInterval> | null = null;

  /** Throws `StartError` when the files cannot be used. */
  constructor(
    private readonly paths: CertificatePaths,
    private readonly log: Log,
    private readonly now: () => number = Date.now,
  ) {
    const found = readPair(paths);
    if (typeof found === 'string') {
      throw new StartError('certificate-files', HELP[found]);
    }
    this.#current = found;
    this.#warnIfOld();
  }

  get credential(): Credential {
    return this.#current;
  }

  /** The new pair, or `null` when there is none. What is broken is not used. */
  reread(): Credential | null {
    const found = readPair(this.paths);
    if (typeof found === 'string') {
      this.log.warning('certificate-files-not-used', { reason: found });
      return null;
    }
    const { cert, key } = this.#current;
    const isNew = found.cert !== cert || found.key !== key;
    this.#current = found;
    this.#warnIfOld();
    return isNew ? found : null;
  }

  watch(onChange: (credential: Credential) => void): void {
    this.#timer = setInterval(() => {
      const found = this.reread();
      if (found === null) return;
      onChange(found);
      this.log.info('certificate-replaced');
    }, REREAD_MS);
  }

  #warnIfOld(): void {
    if (validUntil(this.#current) <= this.now()) {
      this.log.warning('certificate-expired');
    }
  }

  [Symbol.dispose](): void {
    if (this.#timer !== null) clearInterval(this.#timer);
  }
}
