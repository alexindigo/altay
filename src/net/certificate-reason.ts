// Why there is no new certificate, in words for people: for the log of the Facade and for the pages of Home. The codes are
// those of the authority (RFC 8555, section 6.7) and the ones that Altay itself uses in `acme/`.

const REFUSED = 'The certificate service gives no certificate for this name.';
const ELSEWHERE =
  'The certificate service got a wrong answer on port 80 of the public name, maybe from another server.';
const BROKEN = 'The certificate service did not answer as it should.';

const REASONS = new Map([
  [
    'connection',
    'The certificate service could not connect to port 80 of the public name.',
  ],
  [
    'dns',
    'The certificate service could not find the public name in the public DNS.',
  ],
  ['unauthorized', ELSEWHERE],
  ['incorrectResponse', ELSEWHERE],
  ['tls', ELSEWHERE],
  [
    'caa',
    'A CAA entry in the public DNS does not allow this certificate service.',
  ],
  ['rejectedIdentifier', REFUSED],
  ['unsupportedIdentifier', REFUSED],
  [
    'rateLimited',
    'The certificate service has had too many requests and wants Altay to wait.',
  ],
  ['transport', 'The public server could not reach the certificate service.'],
  ['timeout', 'The certificate service took too long.'],
  ['server', BROKEN],
  ['serverInternal', BROKEN],
  ['invalidResponse', BROKEN],
  [
    'invalidChain',
    'The new certificate cannot be used. The clock of the public server may be wrong.',
  ],
  ['internal', 'Something went wrong in Altay itself.'],
]);

/** `null` for a code that nobody has met yet: then only the code itself can be shown. */
export function certificateReason(code: string): string | null {
  return REASONS.get(code) ?? null;
}
