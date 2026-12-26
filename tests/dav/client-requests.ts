// Reads the requests of real apps in `tests/dav/clients/`. Each starts with `### <id> <title>`,
// then comment lines, the request line, headers, an empty line and the body.
import type { Answer, World } from './harness.ts';

export type ClientRequest = {
  id: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
};

export function parseRequests(text: string): ClientRequest[] {
  return text.replaceAll('\r\n', '\n').split(/^### /m).slice(1).map((part) => {
    const lines = part.trimEnd().split('\n');
    const id = lines.shift()!.split(' ')[0];
    while (lines[0].startsWith('#')) lines.shift();
    const [method, path] = lines.shift()!.split(' ');
    const headers: Record<string, string> = {};
    while (lines.length > 0 && lines[0] !== '') {
      const line = lines.shift()!;
      const colon = line.indexOf(':');
      headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1)
        .trim();
    }
    return { id, method, path, headers, body: lines.slice(1).join('\n') };
  });
}

export function fill(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{([a-z-]+)\}\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`no value for ${name}`);
    return value;
  });
}

export type Client = (
  id: string,
  values?: Record<string, string>,
  login?: boolean,
) => Promise<Answer>;

/** Sends requests of one file by their ID. Items go out with CRLF, as apps send them. */
export async function clientOf(world: World, file: string): Promise<Client> {
  const requests = new Map(
    parseRequests(
      await Deno.readTextFile(new URL(`clients/${file}`, import.meta.url)),
    ).map((request) => [request.id, request]),
  );
  return async (id, values = {}, login = true) => {
    const request = requests.get(id);
    if (request === undefined) throw new Error(`no request ${id}`);
    const { host, authorization: _, 'content-length': __, ...headers } =
      request.headers;
    if (host === undefined) throw new Error(`no host in ${id}`);
    const all = { host: `127.0.0.1:${world.port}`, ...values };
    const body = fill(request.body, all);
    return await world.send(request.method, request.path, {
      user: login ? 'anna' : null,
      headers: Object.fromEntries(
        Object.entries(headers).map((
          [name, value],
        ) => [name, fill(value, all)]),
      ),
      ...(body === '' ? {} : {
        body: request.method === 'PUT'
          ? `${body}\n`.replaceAll('\n', '\r\n')
          : body,
      }),
    });
  };
}
