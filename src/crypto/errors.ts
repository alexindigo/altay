/** Something sealed did not open. Deliberately without any hint at the cause. */
export class OpenError extends Error {
  override name = 'OpenError';
  constructor() {
    super('cannot open');
  }
}

/** Content is above a limit of the Home-Facade API, section 5.2. */
export class TooLargeError extends Error {
  override name = 'TooLargeError';
  constructor() {
    super('too large');
  }
}

/** Runs all steps of opening. Whatever fails, the caller gets the same error. */
export async function opening<T>(steps: () => Promise<T>): Promise<T> {
  try {
    return await steps();
  } catch {
    throw new OpenError();
  }
}
