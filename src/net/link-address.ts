// Where the other server is (Home-Facade API, amendment 31).
//
// The public name never says it. That name says where apps go, and in the home network it leads to Home on purpose. So
// the link has an address of its own: an IP address, or another name that leads only to the public server.

/**
 * As it is stored: `203.0.113.7`, `2001:db8::7` or `vps.example.com`. `null` for anything else, also with a port or with
 * `https://` in front.
 */
export function cleanAddress(text: string): string | null {
  const typed = text.trim().replace(/^\[(.*)\]$/, '$1');
  const isV6 = typed.includes(':');
  if (/[\s/\\?#@%]/.test(typed)) return null;
  const host = URL.parse(`https://${isV6 ? `[${typed}]` : typed}/`)?.hostname;
  if (!host) return null;
  if (isV6) return host.slice(1, -1);
  // `1.2.3` and `0x7f.1` are numbers for a browser. Whoever typed them meant something else.
  if (/^\d+(\.\d+){3}$/.test(host)) return host === typed ? host : null;
  const name = host.replace(/\.$/, '');
  return name.length <= 253 && name.split('.').every(isLabel) ? name : null;
}

const isLabel = (label: string) =>
  /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label);

export type Place = { address: string; port: number };

export function urlOf({ address, port }: Place): string {
  const host = address.includes(':') ? `[${address}]` : address;
  return new URL(`https://${host}:${port}`).origin;
}

/** The parts of what `urlOf` has made. */
export function placeOf(url: string): Place {
  const { hostname, port } = new URL(url);
  return {
    address: hostname.replace(/^\[|\]$/g, ''),
    port: Number(port || 443),
  };
}

export function isPublicName(address: string, publicName: string): boolean {
  const name = cleanAddress(publicName);
  return name !== null && name === cleanAddress(address);
}

export type AddressProblem =
  /** Neither an IP address nor a name. */
  | 'unusable'
  | 'public-name'
  /** Home reaches itself there. */
  | 'itself';

export class AddressRefused extends Error {
  override name = 'AddressRefused';
  constructor(readonly reason: AddressProblem) {
    super(`not an address for the link: ${reason}`);
  }
}

/** What the admin typed, as it is stored. `publicNames`: of this Home, and of the pairing code. */
export function linkAddress(text: string, publicNames: string[]): string {
  const address = cleanAddress(text);
  if (address === null) throw new AddressRefused('unusable');
  if (publicNames.some((name) => isPublicName(address, name))) {
    throw new AddressRefused('public-name');
  }
  return address;
}
