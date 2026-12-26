import { assertEquals, assertMatch, assertThrows } from '@std/assert';
import {
  formatPassword,
  newPassword,
  parsePassword,
  PASSWORD_BYTES,
} from '#altay/crypto/password.ts';

const PASSWORD = Uint8Array.from({ length: PASSWORD_BYTES }, (_, i) => i * 13);
const TEXT = formatPassword(PASSWORD);

Deno.test('a password is shown in eight groups of four', () => {
  assertMatch(TEXT, /^([a-z2-7]{4}-){7}[a-z2-7]{4}$/);
  assertThrows(() => formatPassword(new Uint8Array(19)), TypeError);
});

Deno.test('newPassword makes different passwords that can be typed back', () => {
  const password = newPassword();
  assertEquals(password.length, PASSWORD_BYTES);
  assertEquals(parsePassword(formatPassword(password)), password);
  assertEquals(
    formatPassword(password) === formatPassword(newPassword()),
    false,
  );
});

Deno.test('spaces, hyphens and letter case are ignored on input', () => {
  const plain = TEXT.replaceAll('-', '');
  const typed = [
    TEXT,
    plain,
    TEXT.toUpperCase(),
    TEXT.replaceAll('-', ' '),
    ` ${TEXT.replaceAll('-', ' - ')} `,
    plain.split('').join('-'),
  ];
  for (const text of typed) assertEquals(parsePassword(text), PASSWORD, text);
});

Deno.test('other input is not a password', () => {
  const wrong = [
    '',
    TEXT.slice(1),
    TEXT + 'a',
    '1' + TEXT.slice(1),
    '\u212a' + TEXT.slice(1),
    TEXT.replaceAll('-', '_'),
    TEXT + '\n',
  ];
  for (const text of wrong) assertEquals(parsePassword(text), null, text);
});
