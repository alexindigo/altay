import { assertEquals, assertThrows } from '@std/assert';
import {
  BadShape,
  base64,
  flag,
  list,
  nullable,
  object,
  oneOf,
  type Shape,
  tagged,
  text,
  whole,
} from '#altay/net/shape.ts';

function refuses(shape: Shape<unknown>, ...values: unknown[]) {
  for (const value of values) assertThrows(() => shape(value), BadShape);
}

Deno.test('object keeps the known fields and leaves out the others', () => {
  const shape = object({ a: whole(0), b: nullable(flag) });
  assertEquals(shape({ a: 1, b: null, c: 'x' }), { a: 1, b: null });
  refuses(shape, null, [], 'a', {}, { a: 1 }, { b: true });
});

Deno.test('object takes nothing from the prototype', () => {
  refuses(object({ toString: (value) => value ?? refuse() }), {});
  function refuse(): never {
    throw new BadShape();
  }
});

Deno.test('list checks every item and its length', () => {
  const shape = list(flag, 2);
  assertEquals(shape([true, false]), [true, false]);
  refuses(shape, [1], [true, true, true], { length: 0 }, null);
});

Deno.test('text, oneOf, flag', () => {
  assertEquals(text(/^a+$/)('aa'), 'aa');
  refuses(text(/^a+$/), 'b', 1, null, ['a']);
  assertEquals(oneOf('a', 'b')('b'), 'b');
  refuses(oneOf('a', 'b'), 'c', null);
  assertEquals(flag(false), false);
  refuses(flag, 0, 'true', undefined);
});

Deno.test('whole takes whole numbers in its range', () => {
  assertEquals(whole(0, 30)(30), 30);
  refuses(whole(0, 30), 31, -1, 1.5, '1', NaN, Infinity, 2 ** 53);
});

Deno.test('base64 also takes megabytes', () => {
  for (const value of ['QQ==', 'QUE=', 'QUFB', 'A'.repeat(8 << 20)]) {
    assertEquals(base64(value), value);
  }
  refuses(base64, '', 'QQ', 'QQ=', '====', 'Q===', 'QQ==QQ==', 'Q-_=', 1);
});

Deno.test('tagged chooses by type', () => {
  type Kind = { type: 'a'; x: number } | { type: 'b' };
  const shape = tagged<Kind>({
    a: object({ type: oneOf('a'), x: whole(0) }),
    b: object({ type: oneOf('b') }),
  });
  assertEquals(shape({ type: 'a', x: 1 }), { type: 'a', x: 1 });
  assertEquals(shape({ type: 'b', x: 1 }), { type: 'b' });
  refuses(shape, { type: 'c' }, { type: 'toString' }, {}, null);
});
