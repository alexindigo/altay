// The way between Home and the Facade, which a test can cut. Neither of the two programs is told.
type Place = { hostname: string; port: number };

export class Cable implements Disposable {
  readonly port: number;
  /** Where the Facade listens. */
  target: Place = { hostname: '127.0.0.1', port: 0 };
  /** Where Home finds this end. */
  #at: string;
  #listener: Deno.TcpListener | null;
  readonly #ends = new Set<Deno.TcpConn>();
  /** Those of them that Home has made. */
  readonly #nears = new Set<Deno.TcpConn>();
  /** How many connections Home has made. */
  made = 0;
  /**
   * As the line of a trial: a connection that begins beside another one, or within these milliseconds after something
   * has passed, opens, and then everything on it is lost.
   */
  losesWithin = 0;
  lost = 0;
  #lastPassed = -Infinity;

  constructor(at = '127.0.0.1') {
    this.#at = at;
    this.#listener = Deno.listen({ hostname: at, port: 0 });
    this.port = this.#listener.addr.port;
    void this.#accept(this.#listener);
  }

  /** How many connections of Home there are. */
  get open(): number {
    return this.#nears.size;
  }

  /** Every connection breaks, and no new one can be made. */
  cut(): void {
    this.#listener?.close();
    this.#listener = null;
    for (const end of this.#ends) this.#close(end);
  }

  mend(): void {
    if (this.#listener !== null) return;
    this.#listener = Deno.listen({ hostname: this.#at, port: this.port });
    void this.#accept(this.#listener);
  }

  /** The Facade has another address from now on, and nobody is at the old one. */
  move(at: string): void {
    this.cut();
    this.#at = at;
    this.mend();
  }

  [Symbol.dispose](): void {
    this.cut();
  }

  async #accept(listener: Deno.TcpListener): Promise<void> {
    for await (const near of listener) void this.#join(near);
  }

  async #join(near: Deno.TcpConn): Promise<void> {
    const isBeside = this.#ends.size > 0;
    this.#ends.add(near);
    this.#nears.add(near);
    this.made++;
    const since = Date.now() - this.#lastPassed;
    if (this.losesWithin > 0 && (isBeside || since < this.losesWithin)) {
      this.lost++;
      // It stays open until Home gives it up, and nothing that comes on it is heard.
      await near.readable.pipeTo(new WritableStream()).catch(() => {});
      return this.#close(near);
    }
    try {
      const far = await Deno.connect(this.target);
      this.#ends.add(far);
      // It was cut while this one was being made.
      if (!this.#ends.has(near)) return this.#close(far);
      await Promise.allSettled([
        near.readable.pipeThrough(this.#watch()).pipeTo(far.writable),
        far.readable.pipeThrough(this.#watch()).pipeTo(near.writable),
      ]);
      this.#close(far);
    } catch {
      // The Facade is not there.
    } finally {
      this.#close(near);
    }
  }

  #watch() {
    return new TransformStream<Uint8Array<ArrayBuffer>>({
      transform: (bytes, controller) => {
        this.#lastPassed = Date.now();
        controller.enqueue(bytes);
      },
    });
  }

  #close(end: Deno.TcpConn): void {
    this.#nears.delete(end);
    if (!this.#ends.delete(end)) return;
    try {
      end.close();
    } catch {
      // The other side was faster.
    }
  }
}
