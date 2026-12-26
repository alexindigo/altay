import { assertThrows } from '@std/assert';
import { Budget, Undecided } from '#altay/content/limits.ts';

Deno.test('a budget ends after its steps', () => {
  const budget = new Budget(3);
  budget.spend();
  budget.spend(2);
  assertThrows(() => budget.spend(), Undecided);
});
