// A server on a real port, and a client that sends what apps send.
import { createDav } from '#altay/dav/app.ts';
import {
  child,
  children,
  type Element,
  elements,
  parseXml,
  textOf,
} from '#altay/dav/xml.ts';
import { DAV } from '#altay/dav/names.ts';
import type { FakeVault, FakeVaultOptions } from '#altay/testing/fake-vault.ts';
import { basic, family, PASSWORD, xml } from './samples.ts';
import { SmallContent } from './small-content.ts';

export type Answer = {
  status: number;
  headers: Headers;
  text: string;
  xml: Element | null;
};

export type Call = {
  headers?: Record<string, string>;
  body?: string | Uint8Array<ArrayBuffer>;
  /** `null` sends no login. */
  user?: string | null;
  password?: string;
};

export type World = {
  vault: FakeVault;
  content: SmallContent;
  port: number;
  origin: string;
  send(method: string, path: string, call?: Call): Promise<Answer>;
};

export async function withServer(
  run: (world: World) => Promise<void>,
  options: FakeVaultOptions = {},
  vault: FakeVault = family(options),
): Promise<void> {
  const content = new SmallContent();
  const handler = await createDav({
    vault,
    content,
    mayCreate: options.role !== 'facade',
  });
  const server = Deno.serve(
    { port: 0, hostname: '127.0.0.1', onListen: () => {} },
    handler,
  );
  const { port } = server.addr;
  const origin = `http://127.0.0.1:${port}`;
  try {
    await run({
      vault,
      content,
      port,
      origin,
      send: (method, path, call = {}) => send(origin, method, path, call),
    });
  } finally {
    await server.shutdown();
  }
}

async function send(
  origin: string,
  method: string,
  path: string,
  { headers, body, user = 'anna', password = PASSWORD }: Call,
): Promise<Answer> {
  const response = await fetch(origin + path, {
    method,
    body,
    redirect: 'manual',
    headers: {
      ...(user === null ? {} : { authorization: basic(user, password) }),
      ...headers,
    },
  });
  const text = await response.text();
  const isXml = response.headers.get('content-type')
    ?.startsWith('application/xml') && text !== '';
  return {
    status: response.status,
    headers: response.headers,
    text,
    xml: isXml ? parseXml(text) : null,
  };
}

/** The name of the element in `DAV:error`. */
export function conditionOf(answer: Answer): string | null {
  if (answer.xml?.name !== 'error') return null;
  return elements(answer.xml)[0]?.name ?? null;
}

export type Part = {
  href: string;
  status: string | null;
  /** Local names and values of the properties with 200. */
  found: Map<string, Element>;
  /** Local names of the properties with another status. */
  other: Map<string, string>;
};

/** The `response` elements of a `multistatus`. */
export function partsOf(answer: Answer): Part[] {
  if (answer.xml?.name !== 'multistatus') {
    throw new Error(`no multistatus but ${answer.status}`);
  }
  return children(answer.xml, DAV, 'response').map(readPart);
}

export function readPart(part: Element): Part {
  const status = child(part, DAV, 'status');
  const result: Part = {
    href: textOf(child(part, DAV, 'href')!),
    status: status === null ? null : textOf(status),
    found: new Map(),
    other: new Map(),
  };
  for (const group of children(part, DAV, 'propstat')) {
    const line = textOf(child(group, DAV, 'status')!);
    const props = elements(child(group, DAV, 'prop')!);
    if (props.length === 0) throw new Error('empty propstat');
    for (const prop of props) {
      if (line === 'HTTP/1.1 200 OK') result.found.set(prop.name, prop);
      else result.other.set(prop.name, line);
    }
  }
  return result;
}

export function valueOf(part: Part, name: string): string | null {
  const element = part.found.get(name);
  return element === undefined ? null : textOf(element);
}

/** Local names of the elements directly inside a property. */
export function namesIn(part: Part, name: string): string[] {
  const element = part.found.get(name);
  return element === undefined
    ? []
    : elements(element).map((entry) => entry.name);
}

export const ICS = { 'content-type': 'text/calendar; charset=utf-8' };
export const VCF = { 'content-type': 'text/vcard; charset=utf-8' };

export async function put(
  world: World,
  path: string,
  body: string,
  headers: Record<string, string> = path.includes('/contacts/') ? VCF : ICS,
): Promise<string> {
  const answer = await world.send('PUT', path, { body, headers });
  if (answer.status !== 201 && answer.status !== 204) {
    throw new Error(`PUT gave ${answer.status}`);
  }
  return answer.headers.get('etag')!;
}

export function propfindBody(...names: string[]): string {
  const inner = names.map((name) => `<${name}/>`).join('');
  return xml('D:propfind', `<D:prop>${inner}</D:prop>`);
}
