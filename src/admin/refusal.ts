// Why a request is refused. The texts are for the person who asked: no IDs, no names and no secrets.
import {
  ERROR_STATUS,
  type ErrorCode,
  type Failure,
  type FieldName,
  type Timestamp,
} from './types.ts';

const MESSAGES: Record<ErrorCode, string> = {
  bad_request: 'The request could not be read.',
  invalid: 'This value cannot be used.',
  signed_out: 'Sign in first.',
  bad_login: 'The username or the password is wrong.',
  bad_origin: 'Changes from other websites are not accepted.',
  admin_only: 'Only the admin can do this.',
  bad_code: 'This is not the setup code from the log of Altay.',
  bad_password: 'The current password is wrong.',
  not_found: 'This does not exist, or not any more.',
  setup_needed: 'Altay has not been set up yet.',
  setup_done: 'Altay has been set up already.',
  username_taken: 'Someone has this username already.',
  last_admin: 'The only admin cannot be removed.',
  is_owner: 'The owner always has access.',
  changed: 'This has changed meanwhile. Look at it again before you decide.',
  collection_removed: 'Its calendar or address book was removed.',
  no_certificate: 'Apps cannot connect until Home has a valid certificate.',
  in_use:
    'This device has connected already. For a new password, the admin has to remove it and add it again.',
  bad_pairing_code: 'This is not a whole pairing code.',
  bad_address:
    'Enter an IP address or a name, without https:// and without a port.',
  public_name:
    'This is the public name. In your home network it leads to Home. Enter the address of the public server.',
  own_address:
    'This address leads to Home itself. Enter the address of the public server.',
  pairing_expired: 'This code no longer works. Get a new one.',
  server_taken: 'This public server is paired with another Home.',
  already_paired: 'Home has a public server already.',
  not_paired: 'Home has no public server.',
  server_unreachable: 'The public server does not answer.',
  wrong_server: 'Another server answers at this address.',
  server_version: 'The public server runs a version that does not fit.',
  not_ready: 'The restore is not finished yet.',
  paused: 'There were too many tries. Wait before you try again.',
  storage_full: 'The disk of Home is full.',
  internal: 'Something went wrong in Altay.',
};

export type RefusalDetails = { field?: FieldName; retryAt?: Timestamp };

export class Refusal extends Error {
  override name = 'Refusal';
  readonly field?: FieldName;
  readonly retryAt?: Timestamp;

  constructor(readonly code: ErrorCode, details: RefusalDetails = {}) {
    super(MESSAGES[code]);
    this.field = details.field;
    this.retryAt = details.retryAt;
  }

  get status(): number {
    return ERROR_STATUS[this.code];
  }

  toFailure(): Failure {
    const { code: error, message, field, retryAt } = this;
    return {
      error,
      message,
      ...(field === undefined ? {} : { field }),
      ...(retryAt === undefined ? {} : { retryAt }),
    };
  }
}

export function invalid(field: FieldName): Refusal {
  return new Refusal('invalid', { field });
}
