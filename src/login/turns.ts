// Work that only a few may do at once, in an order that strangers cannot use to keep somebody out. See the Home-Facade
// API, section 6, "The limit".
import { NotNowError } from '#altay/contract/vault.ts';

export const MAX_WAITING = 200;
export const PATIENCE_MS = 20_000;
export const RETRY_SECONDS = 20;
const MAX_KEPT_PLACES = 500;

/** Not a wrong password: the app has to come again. */
export class BusyError extends NotNowError {
  override name = 'BusyError';
  constructor() {
    super('too many passwords to check', RETRY_SECONDS);
  }
}

export type Place = {
  /** Who comes again with the same name after `BusyError` has the place from before. */
  name: string | null;
  address: string | null;
};

type Arrival = {
  /** How many turns were over by then. */
  over: number;
  /** Of all who came, for those who came during the same turn. */
  number: number;
};

type Waiting = Place & {
  arrival: Arrival;
  start: () => void;
  refuse: () => void;
};

export type TurnsOptions = {
  atOnce: number;
  /** How many turns later an address comes. Asked again at each turn. */
  delay: (address: string | null) => number;
  most?: number;
  patience?: number;
};

export class Turns {
  readonly #options: Required<TurnsOptions>;
  readonly #waiting = new Set<Waiting>();
  readonly #kept = new Map<string, Arrival>();
  #running = 0;
  #over = 0;
  #arrivals = 0;

  constructor(options: TurnsOptions) {
    this.#options = { most: MAX_WAITING, patience: PATIENCE_MS, ...options };
  }

  get waiting(): number {
    return this.#waiting.size;
  }

  /** Throws `BusyError` when it is not its turn in time. */
  async take<T>(place: Place, work: () => Promise<T>): Promise<T> {
    if (this.#running < this.#options.atOnce) this.#running++;
    else await this.#wait(place);
    if (place.name !== null) this.#kept.delete(place.name);
    try {
      return await work();
    } finally {
      this.#over++;
      const next = this.#inOrder()[0];
      if (next === undefined) this.#running--;
      else next.start();
    }
  }

  #wait(place: Place): Promise<void> {
    const { name } = place;
    const arrival = (name === null ? undefined : this.#kept.get(name)) ??
      { over: this.#over, number: this.#arrivals++ };
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const refuse = () => {
      this.#leave(one, timer);
      if (name !== null) this.#keep(name, arrival);
      reject(new BusyError());
    };
    const timer = setTimeout(refuse, this.#options.patience);
    const start = () => {
      this.#leave(one, timer);
      resolve();
    };
    const one: Waiting = { ...place, arrival, start, refuse };
    this.#waiting.add(one);
    if (this.#waiting.size > this.#options.most) {
      this.#inOrder().at(-1)!.refuse();
    }
    return promise;
  }

  #leave(one: Waiting, timer: ReturnType<typeof setTimeout>): void {
    clearTimeout(timer);
    this.#waiting.delete(one);
  }

  #keep(name: string, arrival: Arrival): void {
    this.#kept.delete(name);
    this.#kept.set(name, arrival);
    if (this.#kept.size > MAX_KEPT_PLACES) {
      this.#kept.delete(this.#kept.keys().next().value!);
    }
  }

  #inOrder(): Waiting[] {
    return [...this.#waiting]
      .map((one) => ({
        one,
        turn: one.arrival.over + this.#options.delay(one.address),
      }))
      .sort((a, b) =>
        // Of two that both go first, the difference is not a number.
        a.turn === b.turn
          ? a.one.arrival.number - b.one.arrival.number
          : a.turn - b.turn
      )
      .map(({ one }) => one);
  }
}
