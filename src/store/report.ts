// Telling somebody about a failure is never a failure of its own.

export type Report = (error: unknown) => void;

export function safely(report: Report = () => {}): Report {
  return (error) => {
    try {
      report(error);
    } catch {
      // Nobody is left who could be told.
    }
  };
}

/** Whoever only watches cannot stop what they watch: their failure is reported, and that is all. */
export function watching<T>(
  tell: (news: T) => void = () => {},
  report?: Report,
): (news: T) => void {
  const told = safely(report);
  return (news) => {
    try {
      tell(news);
    } catch (error) {
      told(error);
    }
  };
}
