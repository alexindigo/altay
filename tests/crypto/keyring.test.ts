import { assertEquals, assertRejects } from '@std/assert';
import type { DeviceRecord } from '#altay/contract/revision.ts';
import { OpenError, TooLargeError } from '#altay/crypto/errors.ts';
import { openKeyring, sealKeyring } from '#altay/crypto/keyring.ts';
import { deviceKeys } from '#altay/crypto/keys.ts';
import { counting, KEYRING, sampleId, sampleRoot } from './sample.ts';

const { verifier, unlock } = await deviceKeys(counting(0, 32));
const DEVICE = { device: sampleId(1), version: 3, verifier };

Deno.test('a keyring opens with its password', async () => {
  const record = await sealKeyring(unlock, DEVICE, KEYRING);
  assertEquals({ ...record, keyring: '' }, { ...DEVICE, keyring: '' });
  assertEquals(await openKeyring(unlock, record), KEYRING);
  const empty = { ...KEYRING, collections: [] };
  assertEquals(
    await openKeyring(unlock, await sealKeyring(unlock, DEVICE, empty)),
    empty,
  );
});

Deno.test('a change of any field, or another password, is refused', async () => {
  const record = await sealKeyring(unlock, DEVICE, KEYRING);
  const other = await sealKeyring(unlock, { ...DEVICE, version: 4 }, KEYRING);
  const changes: Record<keyof DeviceRecord, unknown[]> = {
    device: [sampleId(2), '', null],
    version: [2, 4, '3'],
    verifier: [sampleRoot(0), '', null],
    keyring: [other.keyring, '', 'AQ==', null],
  };
  for (const [field, values] of Object.entries(changes)) {
    for (const value of values) {
      const changed = { ...record, [field]: value } as DeviceRecord;
      const error = await assertRejects(
        () => openKeyring(unlock, changed),
        OpenError,
        'cannot open',
        field,
      );
      assertEquals(error.cause, undefined);
    }
  }
  const wrong = await deviceKeys(counting(1, 32));
  await assertRejects(() => openKeyring(wrong.unlock, record), OpenError);
  await assertRejects(() => openKeyring(counting(0, 5), record), OpenError);
});

Deno.test('a keyring may have 1 MiB and not more', async () => {
  const base = { ...KEYRING, username: '' };
  const room = 1024 * 1024 - JSON.stringify(base).length;
  const full = { ...KEYRING, username: 'x'.repeat(room) };
  const record = await sealKeyring(unlock, DEVICE, full);
  assertEquals(await openKeyring(unlock, record), full);
  const over = { ...full, username: full.username + 'x' };
  await assertRejects(
    () => sealKeyring(unlock, DEVICE, over),
    TooLargeError,
  );
});
