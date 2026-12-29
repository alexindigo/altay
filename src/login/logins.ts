// From a device password to its keys: slowly the first time, and quickly as long as the process remembers it. See the
// Home-Facade API, sections 5.1 and 6. Whether the password is right is not decided here, but in the database each time.
import {
  type Bytes,
  joinBytes,
  randomBytes,
  toBase64,
} from '#altay/crypto/bytes.ts';
import {
  type DeviceKeys,
  deviceKeys,
  importSealingKey,
  phraseKey,
} from '#altay/crypto/keys.ts';
import {
  type Cost,
  type Login,
  MEMORY_COST,
  PHRASE_COST,
  stretch,
} from '#altay/crypto/scrypt.ts';
import { Remembered, type Slot } from './remembered.ts';
import { Standing } from './standing.ts';
import { Turns } from './turns.ts';

export type Costs = { phrase: Cost; memory: Cost };
export const COSTS: Costs = { phrase: PHRASE_COST, memory: MEMORY_COST };

export type Attempt = Login & {
  /** Of the installation. */
  salt: Bytes;
  /** `null`: not from outside, but Home's own work for the admin. */
  address: string | null;
};

export type Opened = DeviceKeys & {
  /** Must be told whether there is a device with these keys. */
  settle: (isRight: boolean) => void;
};

/** One for each process. */
export class Logins {
  readonly #costs: Costs;
  readonly #random = randomBytes(32);
  readonly #remembered: Remembered;
  readonly #standing = new Standing();
  /** Each takes 64 MiB, so there is never more than one. */
  readonly #slow: Turns;
  readonly #quick: Turns;
  readonly #deriving = new Map<string, Promise<Bytes>>();

  constructor(
    clock: () => number,
    costs: Costs = COSTS,
    remembered: Remembered = new Remembered(clock),
  ) {
    this.#costs = costs;
    this.#remembered = remembered;
    const delay = (address: string | null) => this.#standing.delay(address);
    this.#slow = new Turns({ atOnce: 1, delay });
    this.#quick = new Turns({ atOnce: 2, delay });
  }

  /** Throws `BusyError` when too many others wait. */
  async open(attempt: Attempt): Promise<Opened> {
    const { address } = attempt;
    const slot = await this.#quick.take(
      { name: null, address },
      () => this.#slotOf(attempt),
    );
    // Nothing waits between these, so nobody derives what somebody else already does.
    const known = this.#deriving.get(slot.name) ?? this.#remembered.find(slot);
    const isNew = known === null;
    const key = await (known ?? this.#derive(attempt, slot));
    return {
      ...await deviceKeys(key),
      settle: (isRight) => {
        this.#remembered.settle(slot, isRight);
        // One typing mistake makes many requests, and counts once.
        if (isRight || isNew) this.#standing.note(address, isRight);
      },
    };
  }

  async #slotOf({ salt, ...login }: Attempt): Promise<Slot> {
    const both = joinBytes(this.#random, salt);
    const made = await stretch(login, both, this.#costs.memory, 64);
    return {
      name: toBase64(made.slice(0, 32)),
      key: await importSealingKey(made.slice(32)),
    };
  }

  #derive(attempt: Attempt, slot: Slot): Promise<Bytes> {
    const { name } = slot;
    const place = { name, address: attempt.address };
    const work = this.#slow.take(place, async () => {
      const key = await phraseKey(attempt, attempt.salt, this.#costs.phrase);
      await this.#remembered.keep(slot, key);
      return key;
    }).finally(() => this.#deriving.delete(name));
    this.#deriving.set(name, work);
    return work;
  }
}
