// The way between Home and the Facade, which a test can cut. Neither of the two programs is told.
export class Cable implements Disposable {
  readonly port: number;
  /** The port where the Facade listens. */
  target = 0;
  #listener: Deno.TcpListener | null;
  readonly #ends = new Set<Deno.TcpConn>();

  constructor() {
    this.#listener = Deno.listen({ hostname: '127.0.0.1', port: 0 });
    this.port = this.#listener.addr.port;
    void this.#accept(this.#listener);
  }

  /** Every connection breaks, and no new one can be made. */
  cut(): void {
    this.#listener?.close();
    this.#listener = null;
    for (const end of this.#ends) this.#close(end);
  }

  mend(): void {
    this.#listener ??= Deno.listen({ hostname: '127.0.0.1', port: this.port });
    void this.#accept(this.#listener);
  }

  [Symbol.dispose](): void {
    this.cut();
  }

  async #accept(listener: Deno.TcpListener): Promise<void> {
    for await (const near of listener) void this.#join(near);
  }

  async #join(near: Deno.TcpConn): Promise<void> {
    this.#ends.add(near);
    try {
      const far = await Deno.connect({
        hostname: '127.0.0.1',
        port: this.target,
      });
      this.#ends.add(far);
      // It was cut while this one was being made.
      if (!this.#ends.has(near)) return this.#close(far);
      await Promise.allSettled([
        near.readable.pipeTo(far.writable),
        far.readable.pipeTo(near.writable),
      ]);
      this.#close(far);
    } catch {
      // The Facade is not there.
    } finally {
      this.#close(near);
    }
  }

  #close(end: Deno.TcpConn): void {
    if (!this.#ends.delete(end)) return;
    try {
      end.close();
    } catch {
      // The other side was faster.
    }
  }
}
