// A new password from whoever runs the command: typed twice without showing it, or one line from another program. Never
// from the arguments, because every user of the machine can read those.
import { StartError } from './start-error.ts';

export interface Input {
  isTerminal(): boolean;
  /** Raw: keys arrive one by one, and the terminal does not show them. */
  setRaw(isRaw: boolean): void;
  read(buffer: Uint8Array): Promise<number | null>;
}

/** Far more than a password can have. */
const MAX_BYTES = 8192;

const NOTHING = 'Nothing was changed.';

export function readNewPassword(
  input: Input,
  say: (text: string) => void,
): Promise<string> {
  return input.isTerminal() ? typedTwice(input, say) : oneLine(input);
}

async function typedTwice(
  input: Input,
  say: (text: string) => void,
): Promise<string> {
  const keys = new Keys(input);
  const ask = async (question: string) => {
    say(question);
    try {
      return await keys.line();
    } finally {
      say('\n');
    }
  };
  input.setRaw(true);
  try {
    const first = await ask('New web password: ');
    if (await ask('The same again: ') === first) return first;
  } finally {
    input.setRaw(false);
  }
  throw new StartError(
    'not-the-same',
    `These two are not the same. ${NOTHING}`,
  );
}

/** Both lines can arrive at once, for example from a password manager. */
class Keys {
  readonly #input: Input;
  readonly #decoder = new TextDecoder();
  #waiting: string[] = [];

  constructor(input: Input) {
    this.#input = input;
  }

  async #next(): Promise<string> {
    const buffer = new Uint8Array(1024);
    while (this.#waiting.length === 0) {
      const length = await this.#input.read(buffer);
      if (length === null) throw cancelled();
      const part = buffer.subarray(0, length);
      this.#waiting = [...this.#decoder.decode(part, { stream: true })];
    }
    return this.#waiting.shift()!;
  }

  async line(): Promise<string> {
    let typed: string[] = [];
    while (true) {
      const key = await this.#next();
      switch (key) {
        case '\r':
        case '\n':
          return typed.join('');
        case '\x03': // Ctrl+C
        case '\x04': // Ctrl+D
          throw cancelled();
        case '\x7f':
        case '\b':
          typed.pop();
          break;
        case '\x15': // Ctrl+U
          typed = [];
          break;
        case '\x1b':
          await this.#skipSequence();
          break;
        default:
          // Others have no sign, so nobody could type them into the page.
          if (!/\p{Cc}/u.test(key)) typed.push(key);
      }
    }
  }

  /** An arrow or another key that is no character. */
  async #skipSequence(): Promise<void> {
    const kind = await this.#next();
    if (kind === 'O') await this.#next();
    if (kind !== '[') return;
    while (!/[@-~]/.test(await this.#next()));
  }
}

function cancelled(): StartError {
  return new StartError('cancelled', NOTHING);
}

async function oneLine(input: Input): Promise<string> {
  const all = new Uint8Array(MAX_BYTES + 1);
  let length = 0;
  while (length < all.length) {
    const read = await input.read(all.subarray(length));
    if (read === null) break;
    length += read;
  }
  if (length === 0) {
    throw new StartError(
      'no-password',
      `There is no terminal to ask, and no password on the standard input. With Docker, use: docker exec -it. ${NOTHING}`,
    );
  }
  const text = length > MAX_BYTES ? null : decode(all.subarray(0, length));
  const line = text?.replace(/\r?\n$/, '');
  if (line === undefined || /[\r\n]/.test(line)) {
    throw new StartError(
      'not-one-line',
      `The standard input is not one line with a password. ${NOTHING}`,
    );
  }
  return line;
}

function decode(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
