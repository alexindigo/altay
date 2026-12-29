import { assert, assertEquals } from '@std/assert';
import { certificateReason } from '#altay/net/certificate-reason.ts';

Deno.test('the reasons that somebody can do something about are in words', () => {
  for (
    const [code, words] of [
      ['connection', 'could not connect to port 80'],
      ['dns', 'could not find the public name'],
      ['unauthorized', 'maybe from another server'],
      ['caa', 'CAA entry'],
      ['rateLimited', 'too many requests'],
      ['transport', 'could not reach the certificate service'],
      ['invalidChain', 'clock'],
    ]
  ) assert(certificateReason(code)?.includes(words), code);
});

Deno.test('of an unknown code there are no words', () => {
  for (const code of ['somethingNew', 'constructor', '']) {
    assertEquals(certificateReason(code), null);
  }
});
