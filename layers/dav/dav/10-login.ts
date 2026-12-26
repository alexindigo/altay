// Every request below /dav/ needs a login, also OPTIONS and unknown methods.
export { loginMiddleware as default } from '#altay/dav/handler.ts';
