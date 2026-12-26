// The three steps of the first setup. The code and the password are only here, in memory, until the last step.
import type { Setup } from '../../../src/admin/types.ts';
import type { Problem } from './api.ts';

export type SetupStep = 'code' | 'person' | 'calendar';

export function createSetup() {
  let code: string | null = null;
  let person: Setup['person'] | null = null;
  let problem: Problem | null = null;

  return {
    person: () => person,
    setCode(value: string): void {
      code = value;
    },
    setPerson(value: Setup['person']): void {
      person = value;
    },
    /** The first step that has not been done, up to `wanted`. After a reload everything starts again. */
    reachable(wanted: SetupStep): SetupStep {
      if (wanted === 'code' || code === null) return 'code';
      return wanted === 'person' || person === null ? 'person' : 'calendar';
    },
    request(calendar: Setup['calendar']): Setup {
      if (code === null || person === null) {
        throw new Error('The setup is not complete');
      }
      return { code, person, calendar };
    },
    /** What Home refused at the end, for the step where it is corrected. */
    setProblem(value: Problem): void {
      problem = value;
    },
    /** Once. */
    takeProblem(): Problem | null {
      const taken = problem;
      problem = null;
      return taken;
    },
    clear(): void {
      code = null;
      person = null;
    },
  };
}

/** Where a mistake of the last request has to be corrected. */
export function stepOfProblem(problem: Problem): SetupStep {
  if (problem.code === 'bad_code' || problem.field === 'code') return 'code';
  return problem.field === 'username' || problem.field === 'password'
    ? 'person'
    : 'calendar';
}
