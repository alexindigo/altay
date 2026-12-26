// Home serves the Facade's certificate on the LAN, with a key that Home itself made. See section 8.6.
import { chainPin } from './acme/chain.ts';
import { type Credential, pinOfPrivateKey, samePin } from './certificate.ts';
import type { TlsStatus } from './link-calls.ts';

/** The chain with the key of Home that belongs to it, or `null`. `keys` are PKCS#8 PEM. */
export function homeCredential(
  status: Pick<TlsStatus, 'chain' | 'keyPin'>,
  keys: string[],
): Credential | null {
  const { chain, keyPin } = status;
  if (!chain || !keyPin) return null;
  try {
    if (!samePin(chainPin(chain), keyPin)) return null;
  } catch {
    return null;
  }
  const key = keys.find((one) => pinOfPrivateKey(one) === keyPin);
  return key === undefined ? null : { cert: chain, key };
}
