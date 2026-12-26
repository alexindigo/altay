/** Waits until no work is left, also none that was added meanwhile, or until the time is over. */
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
