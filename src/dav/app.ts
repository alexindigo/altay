// The DAV layer as one HTTP handler.
import { fromFileUrl } from '@std/path';
import { pathfinder } from '@pathfinder/pathfinder';
import type { Content } from '#altay/contract/content.ts';
import type { Vault } from '#altay/contract/vault.ts';
import type { Services } from './handler.ts';
import { COMPLIANCE } from './http.ts';
import { decodeSegment, parsePath, ROOT } from './paths.ts';
import { ReadVersions } from './read-versions.ts';

export type DavOptions = {
  vault: Vault;
  content: Content;
  /** True on Home and false on a Facade, where only Home can make or remove calendars. */
  mayCreate: boolean;
};

export type DavHandler = (
  request: Request,
  info?: unknown,
) => Promise<Response>;

const LAYER = fromFileUrl(new URL('../../layers/dav/', import.meta.url));

/** Whether a request belongs to this layer. `GET /` stays free for the web page. */
export function isDavRequest(method: string, pathname: string): boolean {
  const { kind } = parsePath(pathname);
  if (pathname === '/') return method === 'PROPFIND' || method === 'OPTIONS';
  return kind !== 'unknown' || pathname.startsWith(ROOT);
}

/** Answers everything that `isDavRequest` names. */
export async function createDav(options: DavOptions): Promise<DavHandler> {
  const services: Services = { ...options, reads: new ReadVersions() };
  const app = await pathfinder({ roots: [LAYER], app: services });
  return async (request, info) => {
    const { pathname } = new URL(request.url);
    // The router has pages of its own, such as `/_status`.
    if (!isDavRequest(request.method, pathname)) {
      return new Response(null, { status: 404 });
    }
    // The router cannot read such a path.
    if (decodeSegment(pathname) === null) {
      return new Response(null, { status: 400, headers: { dav: COMPLIANCE } });
    }
    return await app(request, info);
  };
}
