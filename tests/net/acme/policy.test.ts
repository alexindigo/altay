import { assertEquals } from '@std/assert';
import {
  answerUntil,
  failureDelay,
  LONGEST_WAIT,
  pauseAfter,
  renewAt,
  retryAt,
} from '#altay/net/acme/policy.ts';
import { DAY } from './fake-ca.ts';

const NOW = Date.UTC(2026, 0, 1);
const MINUTE = 60_000;

Deno.test('retryAt reads seconds and dates', () => {
  assertEquals(retryAt('120', NOW), NOW + 120_000);
  assertEquals(retryAt('0', NOW), NOW);
  assertEquals(
    retryAt('Thu, 01 Jan 2026 00:01:00 GMT', NOW),
    NOW + MINUTE,
  );
  assertEquals(retryAt('9999999999', NOW), NOW + LONGEST_WAIT);
  for (
    const value of [
      undefined,
      '',
      '-1',
      '1.5',
      'soon',
      'Wed, 31 Dec 2025 23:59:59 GMT',
      'Thu, 01 Jan 2026 99:99:99 GMT',
    ]
  ) assertEquals(retryAt(value, NOW), undefined);
});

Deno.test('failures wait 1, 10 and 100 minutes, then a day', () => {
  assertEquals([1, 2, 3, 4, 50].map(failureDelay), [
    MINUTE,
    10 * MINUTE,
    100 * MINUTE,
    DAY,
    DAY,
  ]);
});

Deno.test('pauseAfter follows the authority and does not repeat what cannot work', () => {
  const problem = (code: string, status = 0, retry?: string) => ({
    code,
    status,
    retry,
  });
  assertEquals(pauseAfter(problem('dns'), 2, NOW), {
    retryAt: NOW + 10 * MINUTE,
    waitUntil: null,
  });
  assertEquals(pauseAfter(problem('caa'), 1, NOW), {
    retryAt: NOW + DAY,
    waitUntil: null,
  });
  assertEquals(pauseAfter(problem('server', 503, '7200'), 1, NOW), {
    retryAt: NOW + MINUTE,
    waitUntil: NOW + 120 * MINUTE,
  });
  // A limit without a time.
  for (const limited of [problem('rateLimited'), problem('server', 429)]) {
    assertEquals(
      pauseAfter(limited, 1, NOW).waitUntil,
      NOW + 60 * MINUTE,
    );
  }
});

Deno.test('renewAt leaves a third of the time, or half of a short one', () => {
  assertEquals(renewAt(NOW, NOW + 90 * DAY), NOW + 60 * DAY);
  assertEquals(renewAt(NOW, NOW + 6 * DAY), NOW + 3 * DAY);
});

Deno.test('answerUntil ends with the question, and after a week at most', () => {
  const at = (time: number) => new Date(time).toISOString();
  assertEquals(answerUntil(at(NOW + DAY), NOW), NOW + DAY);
  for (const other of [at(NOW + 30 * DAY), at(NOW - 1), 'x', undefined, 5]) {
    assertEquals(answerUntil(other, NOW), NOW + LONGEST_WAIT);
  }
});
