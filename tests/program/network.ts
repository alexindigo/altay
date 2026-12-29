// The network of the tests. Home and the public server have an address each, and the DNS at home is the one of
// `docs/INSTALL.md`: there the public name leads to Home. So whoever looks for the public server by that name finds
// Home itself.
import type { LookupFunction } from 'node:net';

/** The name that apps use. */
export const NAME = 'sync.example.org';
export const HOME_AT = '127.0.0.1';
export const FACADE_AT = '127.0.0.2';
/** Behind the cable of `cable.ts`, where nobody else gets. */
export const FACADE_LINK_AT = '127.0.0.3';
/** Where the public server is after it has moved. */
export const NEW_FACADE_AT = '127.0.0.4';
/** Another name for the public server, which leads to it from everywhere. */
export const FACADE_NAME = 'vps.example.org';

const AT_HOME: Record<string, string> = {
  [NAME]: HOME_AT,
  [FACADE_NAME]: FACADE_AT,
};

/** What Home gets when it looks up a name, and what it has asked for. */
export class HomeDns {
  readonly asked: string[] = [];
  /** An address stands for itself. Any other name does not exist. */
  readonly lookup: LookupFunction = (name, options, done) => {
    if (!/^[\d.]+$|:/.test(name)) this.asked.push(name);
    const address = AT_HOME[name] ?? name;
    const family = address.includes(':') ? 6 : 4;
    if (family === 4 && !/^[\d.]+$/.test(address)) {
      const error = Object.assign(new Error('no such name'), {
        code: 'ENOTFOUND',
      });
      return done(error, '', 0);
    }
    if (options.all) done(null, [{ address, family }]);
    else done(null, address, family);
  };
}
