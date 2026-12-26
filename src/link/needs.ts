// Reads that wait until this node has caught up with its peer. See the Home-Facade API, section 11.3.

export class Needs {
  #last = 0;
  readonly #waiting = new Map<number, (done: boolean) => void>();

  /** The number of the newest need. It only grows, also across sessions. */
  get last(): number {
    return this.#last;
  }

  get isWaiting(): boolean {
    return this.#waiting.size > 0;
  }

  /** `done` is false when the link went down. */
  add(): { number: number; done: Promise<boolean> } {
    const number = ++this.#last;
    const done = new Promise<boolean>((resolve) =>
      this.#waiting.set(number, resolve)
    );
    return { number, done };
  }

  /** The peer was asked after every need up to `number` had come, and everything it had is here. */
  settle(number: number): void {
    for (const [one, resolve] of this.#waiting) {
      if (one > number) continue;
      this.#waiting.delete(one);
      resolve(true);
    }
  }

  giveUp(): void {
    for (const resolve of this.#waiting.values()) resolve(false);
    this.#waiting.clear();
  }
}
