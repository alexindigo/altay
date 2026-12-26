// A middleware, because it is for all methods without a file here.
import type { Middleware } from '@pathfinder/pathfinder';
import { redirect } from '#altay/dav/handler.ts';

export default ((request) => redirect(request._raw)) satisfies Middleware;
