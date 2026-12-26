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
