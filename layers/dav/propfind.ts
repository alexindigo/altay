// Apps that find nothing at /.well-known/ ask the root (RFC 6764, section 6).
import { handleWithLogin } from '#altay/dav/handler.ts';
import { propfind } from '#altay/dav/propfind.ts';

export default handleWithLogin(propfind);
