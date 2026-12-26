// Request bodies, answers and errors.
import {
  decodeXml,
  el,
  type Element,
  parseXml,
  serialize,
  XmlError,
} from './xml.ts';
import { parseMediaType } from './media-type.ts';
import { DAV } from './names.ts';

/** No scheduling and no free/busy. */
export const COMPLIANCE =
  '1, 3, access-control, extended-mkcol, calendar-access, addressbook';

export const MAX_XML_BYTES = 2 * 1024 * 1024;

const STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  424: 'Failed Dependency',
  503: 'Service Unavailable',
  507: 'Insufficient Storage',
};

/** Some apps compare this whole line. */
export function statusElement(status: number): Element {
  return el(DAV, 'status', `HTTP/1.1 ${status} ${STATUS_TEXT[status]}`);
}

export function errorElement(condition: Element): Element {
  return el(DAV, 'error', condition);
}

export function xmlResponse(
  status: number,
  root: Element,
  headers: HeadersInit = {},
): Response {
  const all = new Headers(headers);
  all.set('content-type', 'application/xml; charset=utf-8');
  return new Response(serialize(root), { status, headers: all });
}

/** An answer other than success. The condition is sent as in RFC 4918, section 16. */
export class DavError extends Error {
  constructor(
    readonly status: number,
    readonly condition: Element | null = null,
    readonly headers: Record<string, string> = {},
  ) {
    super(`status ${status}`);
    this.name = 'DavError';
  }

  toResponse(): Response {
    return this.condition === null
      ? new Response(null, { status: this.status, headers: this.headers })
      : xmlResponse(this.status, errorElement(this.condition), this.headers);
  }
}

/**
 * Reads at most `limit` bytes. A longer body gives `null`, after skipping a bounded
 * rest, so that the app sees the answer and not a broken connection.
 */
export async function readBody(
  request: Request,
  limit: number,
): Promise<Uint8Array | null> {
  if (request.body === null) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size <= limit) chunks.push(chunk);
    else {
      chunks.length = 0;
      if (size > limit * 8) return null;
    }
  }
  if (size > limit) return null;
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return all;
}

/** Reads the rest of a body that no one needs, up to `limit`. */
export async function skipBody(request: Request, limit: number): Promise<void> {
  if (request.body === null || request.bodyUsed) return;
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > limit) return;
  }
}

/** `null` when there is no body. */
export async function readXml(request: Request): Promise<Element | null> {
  const bytes = await readBody(request, MAX_XML_BYTES);
  if (bytes === null) throw new DavError(413);
  if (bytes.byteLength === 0) return null;
  try {
    const media = parseMediaType(request.headers.get('content-type') ?? '');
    return parseXml(decodeXml(bytes, media.charset));
  } catch (error) {
    if (!(error instanceof XmlError)) throw error;
    throw error.externalEntity
      ? new DavError(403, el(DAV, 'no-external-entities'))
      : new DavError(400);
  }
}
