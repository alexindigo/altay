// What people have to type: four words, such as `walnut-candle-oyster-velvet`. For device passwords and for the code of the
// first setup. See the Home-Facade API, section 6.
import { randomBytes } from './bytes.ts';
import { WORDS } from './words.ts';

export const WORD_COUNT = 4;

const KNOWN: ReadonlySet<string> = new Set(WORDS);
const LONGEST = Math.max(...WORDS.map(({ length }) => length));

/** Each word is as likely as any other one. */
function randomWord(): string {
  // Numbers beyond the last whole round would make the first words more likely.
  const end = 0x10000 - 0x10000 % WORDS.length;
  while (true) {
    const [high, low] = randomBytes(2);
    const number = high * 256 + low;
    if (number < end) return WORDS[number % WORDS.length];
  }
}

export function newPhrase(): string {
  return Array.from({ length: WORD_COUNT }, randomWord).join('-');
}

/**
 * The phrase as `newPhrase` writes it, whatever the case and with or without spaces and hyphens. `null` when it is not
 * four words of the list. No word is the beginning of another one, so there is only one way to read it.
 */
export function parsePhrase(typed: string): string | null {
  // Some keyboards make another dash of a hyphen, and a longer text cannot be a phrase.
  if (typed.length > 1000) return null;
  let rest = typed.replace(/[\s\p{Pd}]/gu, '').toLowerCase();
  const words: string[] = [];
  while (rest !== '' && words.length < WORD_COUNT) {
    const word = firstWord(rest);
    if (word === null) return null;
    words.push(word);
    rest = rest.slice(word.length);
  }
  return rest === '' && words.length === WORD_COUNT ? words.join('-') : null;
}

function firstWord(text: string): string | null {
  for (let length = 1; length <= Math.min(LONGEST, text.length); length++) {
    const start = text.slice(0, length);
    if (KNOWN.has(start)) return start;
  }
  return null;
}
