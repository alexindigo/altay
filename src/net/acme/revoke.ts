// After a theft: Home, which made the key, tells the authority itself. See section 10.4.
import { X509Certificate } from 'node:crypto';
import { AcmeProblem, AcmeWire, base64url, createSigner } from './wire.ts';

const KEY_COMPROMISE = 1; // RFC 5280, section 5.3.1.

/** Signed with the key of the certificate, so it needs neither the Facade nor its account. */
export async function revokeCertificate(options: {
  directory: string;
  chain: string;
  key: string;
  roots?: string[];
  signal: AbortSignal;
}): Promise<void> {
  const wire = new AcmeWire(options.directory, options.roots);
  try {
    const { revokeCert } = await wire.directory(options.signal);
    await wire.post(
      revokeCert,
      await createSigner(options.key),
      null,
      {
        certificate: base64url(
          new Uint8Array(new X509Certificate(options.chain).raw),
        ),
        reason: KEY_COMPROMISE,
      },
      options.signal,
    );
  } catch (error) {
    const done = error instanceof AcmeProblem &&
      error.code === 'alreadyRevoked';
    if (!done) throw error;
  } finally {
    wire.close();
  }
}
