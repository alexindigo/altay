import { assertEquals, assertRejects } from '@std/assert';
import { type Input, readNewPassword } from '#altay/program/password-input.ts';
import { StartError } from '#altay/program/start-error.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

/** Gives one part after the other, and notes what the terminal is told. */
class Typing implements Input {
  readonly said: string[] = [];
  isRaw = false;

  constructor(
    private readonly parts: Uint8Array[],
    private readonly hasTerminal = true,
  ) {}

  isTerminal(): boolean {
    return this.hasTerminal;
  }

  setRaw(isRaw: boolean): void {
    this.isRaw = isRaw;
  }

  read(buffer: Uint8Array): Promise<number | null> {
    assertEquals(this.isRaw, this.hasTerminal, 'nothing may be shown');
    const part = this.parts.shift();
    if (part === undefined) return Promise.resolve(null);
    buffer.set(part);
    return Promise.resolve(part.length);
  }

  async password(): Promise<string> {
    try {
      return await readNewPassword(this, (text) => this.said.push(text));
    } finally {
      assertEquals(this.isRaw, false);
    }
  }

  async failure(): Promise<string> {
    const error = await assertRejects(() => this.password(), StartError);
    return error.event;
  }
}

const typing = (...parts: string[]) => new Typing(parts.map(bytes));
const piped = (...parts: string[]) => new Typing(parts.map(bytes), false);

Deno.test('a password is typed twice, and never shown', async () => {
  const input = typing('s', 'ec', 'ret', '\r', 'secret', '\r');
  assertEquals(await input.password(), 'secret');
  const said = ['New web password: ', '\n', 'The same again: ', '\n'];
  assertEquals(input.said, said);
  assertEquals(await typing('a b\r\ra b\r').failure(), 'not-the-same');
  // Some programs end a line with both, also in two parts.
  assertEquals(await typing('one\r\none\r\n').password(), 'one');
  assertEquals(await typing('one\r', '\none\r', '\n').password(), 'one');
  assertEquals(await typing('one\none\n').password(), 'one');
  assertEquals(await typing('one\r\n\r\n').failure(), 'not-the-same');
  // Both at once, and a character in two parts.
  assertEquals(await typing('one\rone\r').password(), 'one');
  const [first, second] = bytes('\u00e9');
  const split = new Typing([
    Uint8Array.of(first),
    Uint8Array.of(second, 13),
    bytes('\u00e9\r'),
  ]);
  assertEquals(await split.password(), '\u00e9');
});

Deno.test('keys that correct or are no characters', async () => {
  const typed = 'ab\x7fc\u{1f600}\x7f\x1b[A\x1b[1;5C\x1bOPd\t\r';
  assertEquals(await typing(typed, 'wrong\x15acd\r').password(), 'acd');
  assertEquals(await typing('\x7f\x7fa\r', 'a\r').password(), 'a');
  // Escape alone does not swallow the end of the line.
  assertEquals(await typing('a\x1b\r', 'a\r').password(), 'a');
});

Deno.test('two that differ, and somebody who stops', async () => {
  assertEquals(await typing('one\r', 'two\r').failure(), 'not-the-same');
  for (const end of ['\x03', '\x04']) {
    assertEquals(await typing(`on${end}`).failure(), 'cancelled');
    assertEquals(await typing('one\r', `one${end}`).failure(), 'cancelled');
    for (const begun of ['\x1b', '\x1b[', '\x1b[1;', '\x1bO']) {
      const input = typing(begun, end, 'one\r', 'one\r');
      assertEquals(await input.failure(), 'cancelled');
    }
  }
  assertEquals(await typing('one\r', 'on').failure(), 'cancelled');
});

Deno.test('without a terminal it is one line', async () => {
  for (const end of ['', '\n', '\r\n']) {
    const input = piped(' a sec', `ret ${end}`);
    assertEquals(await input.password(), ' a secret ');
    assertEquals(input.said, []);
  }
  assertEquals(await piped().failure(), 'no-password');
  const wrong = ['a\nb', 'a\n\n', 'a\rb', 'x'.repeat(8193)];
  for (const text of wrong) {
    // As much at once as the reader has room for.
    const parts = text.match(/[^]{1,4000}/g)!.map((part) => part);
    const input = piped(...parts);
    assertEquals(await input.failure(), 'not-one-line');
  }
  const broken = new Typing([Uint8Array.of(0xff, 10)], false);
  assertEquals(await broken.failure(), 'not-one-line');
});
