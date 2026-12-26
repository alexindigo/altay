/** Fails instead of hanging when something that must happen does not. Not a check of speed. */
export async function happens<T>(what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`never: ${what}`)), 15_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
