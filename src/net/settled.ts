/**
 * Waits until no work is left, also none that was added meanwhile, or until the time is over. Whoever adds work takes it
 * out of the set when it is done.
 */
export async function settled(
  work: ReadonlySet<Promise<void>>,
  ms: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const end = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      over = true;
      resolve();
    }, ms);
  });
  while (work.size && !over) {
    await Promise.race([Promise.allSettled(work), end]);
  }
  clearTimeout(timer);
}

/** Waits until this is done, or until the time is over. It goes on also then. */
export async function within(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
