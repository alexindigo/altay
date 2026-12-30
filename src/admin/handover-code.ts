// The code in the address of a profile, such as `bdkm-rtwx-hjqs`. Somebody may have to type it on a phone, so it has only
// letters: nobody has to change the keyboard. Without vowels it never makes a word.

const LETTERS = 'bcdfghjkmnpqrstvwxyz';
/** 20 letters, 12 times: almost 52 bits, for something that lasts minutes. */
const LENGTH = 12;

export function newCode(): string {
  let code = '';
  while (code.length < LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    // Every letter has the same chance: 240 is the last multiple of 20.
    if (byte < 240) code += LETTERS[byte % LETTERS.length];
  }
  return inGroups(code);
}

const inGroups = (code: string) => code.match(/.{4}/g)!.join('-');

/** Capital letters, spaces and hyphens do not matter. `null` for anything that is not a code. */
export function cleanCode(typed: string): string | null {
  const code = typed.replace(/[\s-]/g, '').toLowerCase();
  const isCode = code.length === LENGTH &&
    [...code].every((letter) => LETTERS.includes(letter));
  return isCode ? inGroups(code) : null;
}
