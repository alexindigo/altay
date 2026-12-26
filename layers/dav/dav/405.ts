import { handle } from '#altay/dav/handler.ts';
import { methodNotAllowed } from '#altay/dav/options.ts';

export default handle((dav) => methodNotAllowed(dav.target).toResponse());
