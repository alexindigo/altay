// What the thin files in `layers/api/` are made of. Everything that decides who may ask is here, before a route
// sees the request.
import type { Context, PathfinderRequest } from '@pathfinder/pathfinder';
import { BadShape, type Shape } from '#altay/net/shape.ts';
import { StorageFullError } from '#altay/store/store.ts';
import type { Administration, Client, Visitor } from './administration.ts';
import { secretIn } from './browser.ts';
import { Refusal } from './refusal.ts';
import type { Routes } from './types.ts';

export type RouteName = keyof Routes;
export type Who = 'anyone' | 'person' | 'admin';

/** What every answer has. */
export const HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

export const MAX_BODY_BYTES = 256 * 1024;

export type Call<Body, Asker> = {
  home: Administration;
  body: Body;
  visitor: Asker;
  /** The parts of the path that begin with `:`, in their order. */
  path: string[];
  query: URLSearchParams;
  client: Client;
  encrypted: boolean;
  /** Of the answer. */
  headers: Headers;
};

type Answer<Name extends RouteName> = Promise<Routes[Name]['answer']>;

export type Route<Name extends RouteName> = {
  who: Who;
  creates: boolean;
  shape: Shape<Routes[Name]['request']>;
  run: (call: Call<Routes[Name]['request'], Visitor | null>) => Answer<Name>;
};

/** HTTPS and plain HTTP are different websites, and so is another port. */
export function isSameOrigin({ url, headers }: Request): boolean {
  const origin = headers.get('origin');
  return origin !== null && origin === new URL(url).origin;
}

const isRead = (method: string) => method === 'GET' || method === 'HEAD';

/** The one place that answers "who is this, and may they?". */
export async function admit(
  home: Administration,
  request: Request,
  who: Who,
): Promise<Visitor | null> {
  if (!isRead(request.method) && !isSameOrigin(request)) {
    throw new Refusal('bad_origin');
  }
  const visitor = await home.visitor(clientOf(request).secret);
  if (who === 'anyone') return visitor;
  if (visitor === null) throw new Refusal('signed_out');
  if (who === 'admin' && visitor.person.role !== 'admin') {
    throw new Refusal('admin_only');
  }
  return visitor;
}

const isEncrypted = ({ url }: Request) => new URL(url).protocol === 'https:';

function clientOf(request: Request): Client {
  const { headers } = request;
  return {
    userAgent: headers.get('user-agent'),
    secret: secretIn(headers.get('cookie'), isEncrypted(request)),
  };
}

async function readBody<T>(request: Request, shape: Shape<T>): Promise<T> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Refusal('bad_request');
    chunks.push(chunk);
  }
  try {
    const bytes = new Uint8Array(
      await new Blob(chunks as BlobPart[]).arrayBuffer(),
    );
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return shape(text === '' ? null : JSON.parse(text));
  } catch (error) {
    const isWrong = error instanceof BadShape || error instanceof TypeError ||
      error instanceof SyntaxError;
    throw isWrong ? new Refusal('bad_request') : error;
  }
}

/** Nothing about the request goes to the log, only which kind of error it was. */
export function failure(error: unknown): Response {
  let refusal = error;
  if (error instanceof StorageFullError) refusal = new Refusal('storage_full');
  if (!(refusal instanceof Refusal)) {
    const kind = error instanceof Error ? error.name : 'unknown';
    console.error(`api: internal error (${kind})`);
    refusal = new Refusal('internal');
  }
  const known = refusal as Refusal;
  return Response.json(known.toFailure(), {
    status: known.status,
    headers: HEADERS,
  });
}

export type Handler = (
  request: PathfinderRequest,
  context: Context,
) => Promise<Response>;

/** The parts of the path come in the order of the pattern. */
const pathOf = ({ params }: PathfinderRequest) =>
  Object.values(params).map(String);

export function answer<Name extends RouteName>(route: Route<Name>): Handler {
  return async (view, context) => {
    const request = view._raw;
    const home = context.app as Administration;
    try {
      const visitor = await admit(home, request, route.who);
      const headers = new Headers(HEADERS);
      const result = await route.run({
        home,
        visitor,
        body: await readBody(request, route.shape),
        path: pathOf(view),
        query: view.query,
        client: clientOf(request),
        encrypted: isEncrypted(request),
        headers,
      });
      if (result === null) return new Response(null, { status: 204, headers });
      const status = route.creates ? 201 : 200;
      return Response.json(result, { status, headers });
    } catch (error) {
      return failure(error);
    }
  };
}

/** Route 23 is a file, for the admin who has added the device. */
export const profile: Handler = async (view, context) => {
  const home = context.app as Administration;
  try {
    await admit(home, view._raw, 'admin');
    const text = home.profiles.take(pathOf(view)[0]);
    if (text === null) throw new Refusal('not_found');
    return new Response(text, {
      headers: {
        ...HEADERS,
        'content-type': 'application/x-apple-aspen-config',
        'content-disposition': 'attachment; filename="altay.mobileconfig"',
      },
    });
  } catch (error) {
    return failure(error);
  }
};

/** For every path and method without a file. */
export function missing(): Response {
  return failure(new Refusal('not_found'));
}
