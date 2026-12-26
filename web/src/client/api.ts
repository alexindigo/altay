// Calls to Home. The types of every route come from `src/admin/types.ts`.
import type {
  ErrorCode,
  Failure,
  FieldName,
  Routes,
} from '../../../src/admin/types.ts';

export type Problem = {
  /** `offline`: no answer. `unknown`: an answer that is not from Altay. */
  code: ErrorCode | 'offline' | 'unknown';
  message: string;
  field: FieldName | null;
  retryAt: number | null;
};

export class ApiError extends Error {
  readonly problem: Problem;
  constructor(problem: Problem) {
    super(problem.message);
    this.problem = problem;
  }
}

const text = {
  offline:
    'Home did not answer. Check that you are on your home network, and try again.',
  unknown: 'Home gave an unexpected answer. Try again in a moment.',
};

function plainProblem(code: 'offline' | 'unknown'): Problem {
  return { code, message: text[code], field: null, retryAt: null };
}

/** Something that is wrong before Home was asked. */
export function mistake(field: FieldName, message: string): ApiError {
  return new ApiError({ code: 'invalid', message, field, retryAt: null });
}

export function problemOf(error: unknown): Problem {
  return error instanceof ApiError ? error.problem : plainProblem('unknown');
}

function readFailure(body: unknown): Problem {
  const failure = body as Partial<Failure> | null;
  if (
    typeof failure?.error !== 'string' || typeof failure.message !== 'string'
  ) return plainProblem('unknown');
  return {
    code: failure.error,
    message: failure.message,
    field: failure.field ?? null,
    retryAt: failure.retryAt ?? null,
  };
}

export type Call = <K extends keyof Routes>(
  route: K,
  ...options: Routes[K]['request'] extends null
    ? [options?: { path?: string[]; query?: Record<string, string> }]
    : [options: { path?: string[]; body: Routes[K]['request'] }]
) => Promise<Routes[K]['answer']>;

/** `GET /people/:person` with `['a b']` is `['GET', '/people/a%20b']`. */
export function buildUrl(
  route: string,
  path: string[] = [],
  query: Record<string, string> = {},
): [method: string, url: string] {
  const [method, pattern] = route.split(' ');
  let next = 0;
  const filled = pattern.replace(/:[a-z]+/g, () => {
    const part = path[next++];
    if (!part) throw new TypeError('A part of the path is missing');
    return encodeURIComponent(part);
  });
  const search = new URLSearchParams(query).toString();
  return [method, search ? `${filled}?${search}` : filled];
}

export function createApi(ports: {
  fetch(url: string, init: RequestInit): Promise<Response>;
  now(): number;
  /** The session has ended, seen by any call except those of signing in. */
  signedOut(): void;
}) {
  let offset = 0;
  /** Grows with every session that begins here. */
  let sessions = 0;

  function readClock(response: Response): void {
    const home = Date.parse(response.headers.get('Date') ?? '');
    if (!Number.isNaN(home)) offset = home - ports.now();
  }

  const call: Call = async (route, ...[options]) => {
    const { path, query, body } = (options ?? {}) as {
      path?: string[];
      query?: Record<string, string>;
      body?: unknown;
    };
    const [method, url] = buildUrl(route, path, query);
    const asker = sessions;
    let response: Response;
    try {
      response = await ports.fetch(`api/v1${url}`, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        ...(body === undefined ? {} : {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      });
    } catch {
      throw new ApiError(plainProblem('offline'));
    }
    readClock(response);
    if (response.status === 204) return null as never;
    const answer = await response.json().catch(() => undefined);
    if (response.ok && answer !== undefined) {
      if (route === 'POST /session' || route === 'POST /setup') sessions++;
      return answer;
    }
    const problem = readFailure(answer);
    // A late answer to an earlier session says nothing about the present one.
    if (problem.code === 'signed_out' && asker === sessions) ports.signedOut();
    throw new ApiError(problem);
  };

  return {
    call,
    /** Home's clock, because the clock of this computer may be wrong. */
    now: () => ports.now() + offset,
  };
}

export type Api = ReturnType<typeof createApi>;
