// Reasons to stop reading: broken text, or a question that takes too long to answer.

/** The text is not usable. The message never quotes the text. */
export class ContentError extends Error {
  override name = 'ContentError';
}

/** The question cannot be answered: too many steps, or a calendar system that is not supported. */
export class Undecided extends Error {
  override name = 'Undecided';
}

/** Steps for one call. A step is one period, one date or one time zone change that is looked at. */
export const MAX_STEPS = 200_000;

/** Counts the steps of one call, over all its rules and time zones, so that every call ends. */
export class Budget {
  #left: number;

  constructor(steps: number = MAX_STEPS) {
    this.#left = steps;
  }

  spend(steps = 1): void {
    this.#left -= steps;
    if (this.#left < 0) throw new Undecided('too many steps');
  }
}
