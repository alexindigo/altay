import { assertEquals, assertMatch } from '@std/assert';
import { newPhrase, parsePhrase, WORD_COUNT } from '#altay/crypto/password.ts';
import { WORDS } from '#altay/crypto/words.ts';

const PHRASE = 'walnut-candle-oyster-velvet';

Deno.test('the list has 7,775 words of plain letters, and none begins another one', () => {
  assertEquals(new Set(WORDS).size, 7775);
  assertEquals(WORDS.length, 7775);
  assertEquals(WORDS.filter((word) => !/^[a-z]{3,9}$/.test(word)), []);
  const sorted = [...WORDS].sort();
  const pairs = sorted.slice(1).filter((word, i) => word.startsWith(sorted[i]));
  assertEquals(pairs, []);
});

Deno.test('a new phrase is four words of the list, and never the same one', () => {
  const all = Array.from({ length: 500 }, newPhrase);
  for (const phrase of all) {
    assertMatch(phrase, /^([a-z]{3,9}-){3}[a-z]{3,9}$/);
    assertEquals(parsePhrase(phrase), phrase);
  }
  assertEquals(new Set(all).size, 500);
});

Deno.test('the words of new phrases come from the whole list, each about as often', () => {
  const parts = new Array(5).fill(0);
  const place = new Map(WORDS.map((word, i) => [word, i]));
  for (let i = 0; i < 5000; i++) {
    for (const word of newPhrase().split('-')) {
      parts[Math.floor(place.get(word)! / WORDS.length * parts.length)]++;
    }
  }
  // 4,000 are expected in each part, and the usual difference is 57.
  for (const count of parts) assertEquals(Math.abs(count - 4000) < 400, true);
});

Deno.test('spaces, hyphens and letter case are ignored on input', () => {
  const typed = [
    PHRASE,
    PHRASE.toUpperCase(),
    PHRASE.replaceAll('-', ''),
    PHRASE.replaceAll('-', ' '),
    'Walnut Candle oyster  velvet ',
    PHRASE.replaceAll('-', '\u2013'),
    PHRASE.replaceAll('-', '\u00a0'),
    `${PHRASE}\n`,
  ];
  for (const text of typed) assertEquals(parsePhrase(text), PHRASE, text);
  assertEquals(parsePhrase('yo-yo-T-shirt-yoyo-able'), 'yoyo-tshirt-yoyo-able');
});

Deno.test('other input is not a phrase', () => {
  const words = PHRASE.split('-');
  assertEquals(words.length, WORD_COUNT);
  const wrong = [
    '',
    words.slice(1).join('-'),
    `${PHRASE}-able`,
    `${PHRASE}x`,
    PHRASE.replace('walnut', 'walnit'),
    PHRASE.replaceAll('-', '_'),
    `${PHRASE}${' '.repeat(1000)}`,
    'aaaq-eaye-auda-ocaj-bifq-ydio-b4ib-ceqt',
  ];
  for (const text of wrong) assertEquals(parsePhrase(text), null, text);
});
