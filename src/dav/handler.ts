// What the thin files in `layers/dav/` are made of.
import type {
  Context,
  Middleware,
  PathfinderRequest,
} from '@pathfinder/pathfinder';
import type { Content } from '#altay/contract/content.ts';
import {
  type Condition,
  NotNowError,
  type Session,
  type Vault,
} from '#altay/contract/vault.ts';
import { authenticate, challenge, MAX_SKIPPED_BYTES } from './auth.ts';
import { COMPLIANCE, DavError, skipBody } from './http.ts';
import { checkIf } from './if-header.ts';
import type { ReadVersions } from './read-versions.ts';
import { behind } from './resources.ts';
import { parsePath, ROOT, type Target } from './paths.ts';

export type Services = {
  vault: Vault;
  content: Content;
  /** Where each request comes from. */
  addresses: WeakMap<Request, string>;
  /** Shared by all requests. */
  reads: ReadVersions;
  /** Only Home creates and removes collections. A Facade does not offer it to apps. */
  mayCreate: boolean;
};

export type Dav = Services & {
  request: Request;
  session: Session;
  target: Target;
  /** What the `If` header says about the target. */
  condition: Condition;
  /** False only for a PUT, which keeps the edit before it refuses. Everything else is refused at once. */
  ifHolds: boolean;
};

export type Run = (dav: Dav) => Response | Promise<Response>;

/** No content, names or paths go to the log. */
function failure(error: unknown): Response {
  if (error instanceof DavError) return error.toResponse();
  if (error instanceof NotNowError) {
    return behind(error.retryAfter).toResponse();
  }
  console.error(
    `dav: internal error (${error instanceof Error ? error.name : 'unknown'})`,
  );
  return new Response(null, { status: 500 });
}

type LoginState = { session?: Session };

export async function requireLogin(
  request: Request,
  app: Services,
  state: LoginState,
): Promise<Response | void> {
  try {
    const session = await authenticate(
      app.vault,
      request.headers,
      app.addresses.get(request),
    );
    if (session !== null) {
      state.session = session;
      return;
    }
    await skipBody(request, MAX_SKIPPED_BYTES);
    return withCompliance(challenge());
  } catch (error) {
    return withCompliance(failure(error));
  }
}

export const loginMiddleware: Middleware = (request, context) =>
  requireLogin(
    request._raw,
    context.app as Services,
    context.state as LoginState,
  );

/** Apple apps also read the `DAV` header on answers to other methods than OPTIONS. */
function withCompliance(response: Response): Response {
  response.headers.set('dav', COMPLIANCE);
  return response;
}

export function handle(
  run: Run,
): (request: PathfinderRequest, context: Context) => Promise<Response> {
  return async (request, context) => {
    const raw = request._raw;
    const session = (context.state as LoginState).session as Session;
    let response: Response;
    try {
      const target = parsePath(new URL(raw.url).pathname);
      // RFC 4918, section 10.4: a false `If` stops every method.
      const condition = await checkIf(session, raw.headers, target).catch(
        (error) => {
          const waits = raw.method === 'PUT' && target.kind === 'item';
          if (waits && error instanceof DavError && error.status === 412) {
            return null;
          }
          throw error;
        },
      );
      response = await run({
        ...context.app as Services,
        request: raw,
        session,
        target,
        condition: condition ?? {},
        ifHolds: condition !== null,
      });
    } catch (error) {
      response = failure(error);
    }
    // What is done is done, also when the rest of the body never comes.
    await skipBody(raw, MAX_SKIPPED_BYTES).catch(() => {});
    return withCompliance(response);
  };
}

/** For URLs outside `/dav/`, where no middleware asks for the login. */
export function handleWithLogin(
  run: Run,
): (request: PathfinderRequest, context: Context) => Promise<Response> {
  const inner = handle(run);
  return async (request, context) =>
    await requireLogin(
      request._raw,
      context.app as Services,
      context.state as LoginState,
    ) ?? await inner(request, context);
}

/**
 * `/.well-known/caldav` and `/.well-known/carddav` answer PROPFIND and OPTIONS in place, with the
 * login asked for there. RFC 6764, section 5, wants a redirect, but iOS 27 follows it, meets
 * the 401 at the other end and gives up. Everything else is redirected.
 *
 * The path is relative, so that a proxy in front cannot turn it into a redirect to http, which
 * apps refuse to follow. `no-cache` keeps a wrong one from sticking.
 */
export async function redirect(request: Request): Promise<Response | void> {
  if (request.method === 'PROPFIND' || request.method === 'OPTIONS') return;
  await skipBody(request, MAX_SKIPPED_BYTES);
  return new Response(null, {
    status: 301,
    headers: { location: ROOT, 'cache-control': 'no-cache' },
  });
}
