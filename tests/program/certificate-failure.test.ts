import { assertEquals } from '@std/assert';
import { certificateFailure } from '#altay/program/certificate-failure.ts';
import { localTime } from '#altay/program/log.ts';

const reason =
  'The certificate service could not connect to port 80 of the public name.';

Deno.test('the reason is in words, with the end of the certificate that still works', () => {
  const validUntil = Date.UTC(2027, 0, 4, 17);
  assertEquals(certificateFailure({ code: 'connection', validUntil }), {
    error: 'connection',
    reason,
    validUntil: localTime(new Date(validUntil)),
  });
  assertEquals(certificateFailure({ code: 'connection', validUntil: null }), {
    error: 'connection',
    reason,
  });
});

Deno.test('a code without words is there as it is', () => {
  assertEquals(certificateFailure({ code: 'somethingNew', validUntil: null }), {
    error: 'somethingNew',
  });
});

Deno.test('of something unexpected only the kind is told', () => {
  const cause = new TypeError('/a/secret/path');
  assertEquals(
    certificateFailure({ code: 'internal', validUntil: null, cause }),
    { error: 'TypeError', reason: 'Something went wrong in Altay itself.' },
  );
});
