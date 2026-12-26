// XML in and out. One element type for both directions, with resolved namespaces.
import { parse, type XmlElement } from '@std/xml';
import { ALTAY, APPLE, CALDAV, CALSERVER, CARDDAV, DAV } from './names.ts';

export type Element = {
  ns: string;
  name: string;
  /** Attributes without a namespace. */
  attrs: Record<string, string>;
  children: (Element | string)[];
};

export class XmlError extends Error {
  constructor(readonly externalEntity: boolean) {
    super('request body is not acceptable XML');
    this.name = 'XmlError';
  }
}

export function el(
  ns: string,
  name: string,
  ...children: (Element | string)[]
): Element {
  return { ns, name, attrs: {}, children };
}

export function withAttrs(
  element: Element,
  attrs: Record<string, string>,
): Element {
  return { ...element, attrs };
}

export function href(value: string): Element {
  return el(DAV, 'href', value);
}

export function isNamed(node: Element, ns: string, name: string): boolean {
  return node.ns === ns && node.name === name;
}

export function elements(parent: Element): Element[] {
  return parent.children.filter((child) => typeof child !== 'string');
}

export function children(
  parent: Element,
  ns: string,
  name: string,
): Element[] {
  return elements(parent).filter((child) => isNamed(child, ns, name));
}

export function child(
  parent: Element,
  ns: string,
  name: string,
): Element | null {
  return children(parent, ns, name)[0] ?? null;
}

/** All character data below the element. */
export function textOf(element: Element): string {
  return element.children.map((node) =>
    typeof node === 'string' ? node : textOf(node)
  ).join('');
}

const MAX_DEPTH = 64;
const MAX_ATTRIBUTES = 64;

/**
 * RFC 4918, section 19: UTF-8 and UTF-16 are required. A byte order mark counts first, then
 * the `charset` of the header, then what the document says (RFC 7303, section 3).
 */
export function decodeXml(bytes: Uint8Array, charset?: string | null): string {
  try {
    return new TextDecoder(encodingOf(bytes, charset ?? declaredIn(bytes)), {
      fatal: true,
    }).decode(bytes);
  } catch {
    throw new XmlError(false);
  }
}

/** The encoding in the XML declaration, or UTF-8 if there is none that can be true. */
function declaredIn(bytes: Uint8Array): string {
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const name = /^<\?xml\s[^>]*?\sencoding\s*=\s*["']([\w.:-]+)["']/.exec(start)
    ?.[1].toLowerCase();
  // In UTF-16 the declaration would not be readable like this.
  return name === undefined || name.startsWith('utf-16') || !isEncoding(name)
    ? 'utf-8'
    : name;
}

function isEncoding(name: string): boolean {
  try {
    new TextDecoder(name);
    return true;
  } catch {
    return false;
  }
}

function encodingOf(bytes: Uint8Array, charset: string): string {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return 'utf-8';
  }
  // Without a mark this means big endian (RFC 2781, section 4.3).
  return charset === 'utf-16' ? 'utf-16be' : charset;
}

/** Throws `XmlError`. A document type declaration is always refused. */
export function parseXml(text: string): Element {
  let root: XmlElement;
  try {
    root = parse(text, {
      disallowDoctype: true,
      ignoreComments: true,
      maxDepth: MAX_DEPTH,
      maxAttributes: MAX_ATTRIBUTES,
    }).root;
  } catch {
    throw new XmlError(/<!DOCTYPE[^>]*\b(SYSTEM|PUBLIC)\b/.test(text));
  }
  return resolve(root, '');
}

/** The parser resolves prefixes, but not the default namespace. */
function resolve(node: XmlElement, inherited: string): Element {
  const fallback = node.attributes['xmlns'] ?? inherited;
  const attrs: Record<string, string> = {};
  for (const [name, value] of Object.entries(node.attributes)) {
    if (name !== 'xmlns' && !name.includes(':')) attrs[name] = value;
  }
  const children: (Element | string)[] = [];
  for (const part of node.children) {
    if (part.type === 'element') children.push(resolve(part, fallback));
    else if (part.type === 'text' || part.type === 'cdata') {
      children.push(part.text);
    }
  }
  return {
    ns: node.name.prefix === undefined ? fallback : node.name.uri ?? '',
    name: node.name.local,
    attrs,
    children,
  };
}

const PREFIXES = new Map([
  [DAV, 'd'],
  [CALDAV, 'cal'],
  [CARDDAV, 'card'],
  [CALSERVER, 'cs'],
  [APPLE, 'ical'],
  [ALTAY, 'altay'],
]);

const DECLARATIONS = [...PREFIXES]
  .map(([ns, prefix]) => ` xmlns:${prefix}="${ns}"`).join('');

/**
 * Text for an XML document. Characters that XML 1.0 cannot carry are left out:
 * one of them in one event would make the whole answer unreadable. Line ends
 * become LF, as every XML parser would do.
 */
export function escapeXml(text: string): string {
  return text.replace(/\r\n?/g, '\n')
    // deno-lint-ignore no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])/g, '')
    .replace(/(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function serialize(root: Element): string {
  return `<?xml version="1.0" encoding="utf-8"?>\n${write(root, DECLARATIONS)}`;
}

function write(node: Element, declarations = ''): string {
  const prefix = PREFIXES.get(node.ns);
  const name = prefix !== undefined
    ? `${prefix}:${node.name}`
    : node.ns === ''
    ? node.name
    : `x:${node.name}`;
  let open = name + declarations;
  if (prefix === undefined && node.ns !== '') {
    open += ` xmlns:x="${escapeAttribute(node.ns)}"`;
  }
  for (const [key, value] of Object.entries(node.attrs)) {
    open += ` ${key}="${escapeAttribute(value)}"`;
  }
  if (node.children.length === 0) return `<${open}/>`;
  const inner = node.children.map((part) =>
    typeof part === 'string' ? escapeXml(part) : write(part)
  ).join('');
  return `<${open}>${inner}</${name}>`;
}

function escapeAttribute(value: string): string {
  return escapeXml(value).replace(/"/g, '&quot;').replace(/\n/g, '&#10;')
    .replace(/\t/g, '&#9;');
}
