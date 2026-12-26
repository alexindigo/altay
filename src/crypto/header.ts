// The JSON header inside a seal. See the Home-Facade API, sections 5.3 and 6.
// Reading picks the known fields and checks them. Writing goes through the same check.
import type {
  Keyring,
  KeyringEntry,
  Plain,
  Props,
} from '#altay/contract/revision.ts';
import { type Bytes, fromBase64, fromUtf8, toUtf8 } from './bytes.ts';
import type { Parts } from './envelope.ts';
import { isId } from './ids.ts';
import { ROOT_BYTES } from './keys.ts';
import { isItemName } from './tags.ts';

const EMPTY: Bytes = new Uint8Array(0);

export function writePlain(plain: Plain): Parts {
  switch (plain.kind) {
    case 'item':
      return {
        header: toJson({
          name: itemName(plain.name),
          contentType: text(plain.contentType),
          uid: textOrNull(plain.uid),
        }),
        body: toUtf8(plain.body),
      };
    case 'props':
      return { header: toJson(readProps(plain.props)), body: EMPTY };
    case 'deleted':
      return { header: toJson({ name: itemName(plain.name) }), body: EMPTY };
  }
}

export function readPlain(kind: Plain['kind'], parts: Parts): Plain {
  const header = fields(JSON.parse(fromUtf8(parts.header)));
  if (kind === 'item') {
    return {
      kind,
      name: itemName(header.name),
      contentType: text(header.contentType),
      uid: textOrNull(header.uid),
      body: fromUtf8(parts.body),
    };
  }
  noBody(parts);
  return kind === 'props'
    ? { kind, props: readProps(header) }
    : { kind, name: itemName(header.name) };
}

export function writeKeyring(keyring: Keyring): Parts {
  return { header: toJson(pickKeyring(keyring)), body: EMPTY };
}

export function readKeyring(parts: Parts): Keyring {
  noBody(parts);
  return pickKeyring(JSON.parse(fromUtf8(parts.header)));
}

function readProps(value: unknown): Props {
  const props = fields(value);
  return {
    displayName: text(props.displayName),
    color: textOrNull(props.color),
    order: numberOrNull(props.order),
    description: textOrNull(props.description),
    timezone: textOrNull(props.timezone),
    components: list(props.components).map(text),
  };
}

function pickKeyring(value: unknown): Keyring {
  const keyring = fields(value);
  return {
    account: id(keyring.account),
    username: text(keyring.username),
    collections: list(keyring.collections).map(pickEntry),
  };
}

function pickEntry(value: unknown): KeyringEntry {
  const entry = fields(value);
  return {
    path: text(entry.path),
    id: id(entry.id),
    type: oneOf(entry.type, ['calendar', 'contacts']),
    access: oneOf(entry.access, ['read', 'write']),
    index: root(entry.index),
    seals: list(entry.seals).map((value) => {
      const seal = fields(value);
      return { key: id(seal.key), root: root(seal.root) };
    }),
  };
}

function toJson(value: unknown): Bytes {
  return toUtf8(JSON.stringify(value));
}

function noBody(parts: Parts): void {
  if (parts.body.length !== 0) malformed();
}

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) malformed();
  return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : malformed();
}

function text(value: unknown): string {
  return typeof value === 'string' && value.isWellFormed()
    ? value
    : malformed();
}

function textOrNull(value: unknown): string | null {
  return value === null ? null : text(value);
}

function numberOrNull(value: unknown): number | null {
  return value === null || Number.isFinite(value)
    ? value as number | null
    : malformed();
}

function itemName(value: unknown): string {
  const name = text(value);
  return isItemName(name) ? name : malformed();
}

function id(value: unknown): string {
  const found = text(value);
  return isId(found) ? found : malformed();
}

function root(value: unknown): string {
  const found = text(value);
  return fromBase64(found).length === ROOT_BYTES ? found : malformed();
}

function oneOf<T extends string>(value: unknown, allowed: T[]): T {
  return allowed.find((known) => known === value) ?? malformed();
}

function malformed(): never {
  throw new TypeError('malformed content');
}
