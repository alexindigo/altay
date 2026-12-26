// The keyring of a device, sealed with its password. See the Home-Facade API, section 6.
import type { DeviceRecord, Keyring } from '#altay/contract/revision.ts';
import { type DeviceFields, keyringData } from './associated.ts';
import type { Bytes } from './bytes.ts';
import { type Limits, pad, seal, unpad, unseal } from './envelope.ts';
import { opening } from './errors.ts';
import { readKeyring, writeKeyring } from './header.ts';
import { importSealingKey } from './keys.ts';

/** A keyring is all header. */
export const KEYRING_LIMITS: Limits = { header: 1024 * 1024, body: 0 };

/** Throws `TooLargeError` above the limit. */
export async function sealKeyring(
  unlock: Bytes,
  device: DeviceFields,
  keyring: Keyring,
): Promise<DeviceRecord> {
  const plaintext = pad(writeKeyring(keyring), KEYRING_LIMITS);
  const key = await importSealingKey(unlock);
  return {
    device: device.device,
    version: device.version,
    verifier: device.verifier,
    keyring: await seal(key, keyringData(device), plaintext),
  };
}

/** Throws only `OpenError`. */
export function openKeyring(
  unlock: Bytes,
  record: DeviceRecord,
): Promise<Keyring> {
  return opening(async () => {
    const plaintext = await unseal(
      await importSealingKey(unlock),
      keyringData(record),
      record.keyring,
      KEYRING_LIMITS,
    );
    return readKeyring(unpad(plaintext, KEYRING_LIMITS));
  });
}
