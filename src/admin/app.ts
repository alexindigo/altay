// The web API of Home as one HTTP handler.
import { fromFileUrl } from '@std/path';
import { pathfinder } from '@pathfinder/pathfinder';
import type { Administration } from './administration.ts';
import { failure } from './handler.ts';
import { Refusal } from './refusal.ts';

export type ApiHandler = (
  request: Request,
  info?: unknown,
) => Promise<Response>;

const LAYER = fromFileUrl(new URL('../../layers/api/', import.meta.url));
export const ROOT = '/api/v1/';

/** Whether a request belongs to this layer. */
export function isApiRequest(pathname: string): boolean {
  return pathname.startsWith(ROOT);
}

/** Answers everything that `isApiRequest` names. */
export async function createApi(home: Administration): Promise<ApiHandler> {
  const app = await pathfinder({ roots: [LAYER], app: home });
  return async (request, info) => {
    const { pathname } = new URL(request.url);
    // The router has pages of its own, and cannot read a path that is not UTF-8.
    if (!isApiRequest(pathname) || !isReadable(pathname)) {
      return failure(new Refusal('not_found'));
    }
    // The answers have secrets that are sent once, and HEAD would use one up without showing it.
    if (request.method === 'HEAD') return failure(new Refusal('bad_request'));
    return await app(request, info);
  };
}

function isReadable(pathname: string): boolean {
  try {
    decodeURIComponent(pathname);
    return true;
  } catch {
    return false;
  }
}
