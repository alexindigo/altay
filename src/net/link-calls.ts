// The calls between Home and Facade: their paths, types and checks. See sections 8.2 to 8.6.
import type { Cut, Id, Position, Run } from '#altay/contract/ids.ts';
import type {
  ClearedMark,
  DeviceRecord,
  Entry,
  LogPage,
  OtherEntry,
  RefusedEntry,
  Revision,
  State,
} from '#altay/contract/revision.ts';
import {
  base64,
  flag,
  list,
  nullable,
  object,
  oneOf,
  type Shape,
  tagged,
  text,
  whole,
} from './shape.ts';

export const LINK_PREFIX = '/link/v1/';
export const SESSION_HEADER = 'altay-session';
export const PROTOCOL = 1;
/** A page has at most 8 MiB. The rest is for what surrounds it. */
export const MAX_PAGE_BYTES = 8 * 1024 * 1024;
export const MAX_BODY_BYTES = MAX_PAGE_BYTES + 64 * 1024;
/** Anybody can send this one, so it stays small. */
export const MAX_ENROLL_BYTES = 4096;

export type EnrollRequest = { secret: string; node: Id; protocols: number[] };
export type EnrollResponse = { node: Id; protocol: number };
export type HelloRequest = { protocols: number[] } & State;
export type HelloAnswer = { filled: boolean } & State;
export type HelloResponse =
  & { protocol: number; session: string }
  & HelloAnswer;
/** The time is to the minute, by the clock of the Facade. */
export type DeviceUse = { device: Id; time: number };
/** In one answer. They have to fit beside the largest page. */
export const MAX_USES = 500;
/** `seenTo`: Home has everything of `seen` up to this number of the session, which begins with 0. */
export type ChangesRequest = {
  after: Cut;
  rejected: Position[];
  seenTo: number;
};
/** `seen`: when devices were last used at the Facade. No part of the log, and no position stands for it. */
export type ChangesResponse = LogPage & {
  ask: number;
  /** What the clock of the Facade says now, because the times in `seen` are by that clock. */
  time: number;
  seen: DeviceUse[];
  seenTo: number;
};
export type PushRequest = { after: Cut; answers: number } & LogPage;
export type PushResponse = { processed: Cut };
export type AllRequest = { cursor: string | null };
export type AllPage = {
  devices: DeviceRecord[];
  /** The IDs are on the first page. The marks of deleted conflicts have no limit, so they go on over many pages. */
  removed: { devices: Id[]; collections: Id[]; cleared: ClearedMark[] };
  revisions: Revision[];
  /** Those that Home has not confirmed (amendment 14). */
  refused: RefusedEntry[];
  next: string | null;
};
export type MergePage = {
  home: Position;
  entries: OtherEntry[];
  rejected: Position[];
  revisions: Revision[];
};
/** `facade` is `F` of section 8.5: `null` only if the Facade said so in `hello`. */
export type ResumeRequest = {
  home: Position;
  facade: Cut;
  runs: Run[];
  /** For device passwords, 32 bytes in base64. Without it a Facade cannot let any device in. */
  salt: string;
};
export type TlsMode = 'production' | 'staging';
export type PutTlsRequest = { name: string; key: string; mode: TlsMode };
export type TlsStatus = {
  state: 'none' | 'pending' | 'ready' | 'failed';
  name: string | null;
  /** PEM, the server's own certificate first. */
  chain: string | null;
  /** Base64 SHA-256 of the public key in `chain`. */
  keyPin: string | null;
  notAfter: number | null;
  error: string | null;
  /** After a failure: in how many milliseconds the Facade tries again. 0 when it is due, and while it tries. */
  nextTry: number | null;
};
export type Nothing = Record<never, never>;

export const id = text(/^[a-z2-7]{26}$/);
export const position = text(/^[a-z2-7]{26}\.(?:0|[1-9][0-9]{0,14})$/);
const cut = nullable(position);
const mark = text(/^[A-Za-z0-9_-]{12}$/);
const count = whole(0);
const positions = list(position);
const protocols = list(whole(0), 100);
const run = object<Run>({ run: id, first: count, last: count });
const runs = list(run);

const state = {
  time: count,
  head: cut,
  processed: cut,
  confirmed: cut,
  runs,
  peerRuns: runs,
};

const revision = object<Revision>({
  collection: id,
  object: id,
  rev: position,
  key: id,
  replaces: list(mark, 100),
  kind: oneOf('item', 'props', 'deleted'),
  time: count,
  uidTag: nullable(id),
  sealed: base64,
});

const deviceRecord = object<DeviceRecord>({
  device: id,
  version: whole(1),
  verifier: base64,
  keyring: base64,
});

const clearedFields = {
  collection: id,
  rev: position,
  replaces: list(mark),
};

const otherEntries = {
  started: object({ type: oneOf('started') }),
  merged: object({ type: oneOf('merged') }),
  'key-ready': object({ type: oneOf('key-ready'), collection: id, key: id }),
  device: object({ type: oneOf('device'), record: deviceRecord }),
  'device-removed': object({ type: oneOf('device-removed'), device: id }),
  'collection-removed': object({ type: oneOf('collection-removed'), id }),
  rejected: object({ type: oneOf('rejected'), rev: position }),
  cleared: object({ type: oneOf('cleared'), ...clearedFields }),
};
const otherEntry = tagged<OtherEntry>(otherEntries);
const refused = object<RefusedEntry>({
  type: oneOf('refused'),
  device: id,
  revision,
});
const entryBody = tagged<
  OtherEntry | RefusedEntry | { type: 'revision'; revision: Revision }
>({
  ...otherEntries,
  refused,
  revision: object({ type: oneOf('revision'), revision }),
});
const entryPosition = object({ at: position });
const entry: Shape<Entry> = (value) => ({
  ...entryPosition(value),
  ...entryBody(value),
});
const page = { entries: list(entry), through: cut, head: cut };

const salt = text(/^[A-Za-z0-9+/]{43}=$/);
const cursor = text(/^[\x21-\x7e]{1,1000}$/);
const nothing = object<Nothing>({});
const tlsText = text(/^[\s\S]{0,65536}$/);
const dnsLabel = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const dnsName = text(
  new RegExp(`^(?=.{1,253}$)(?:${dnsLabel}\\.)+(?=[a-z])${dnsLabel}$`),
);

export const enrollRequest = object<EnrollRequest>({
  secret: text(/^[\s\S]*$/), // Any text is a try, and wrong tries are counted.
  node: id,
  protocols,
});
export const enrollResponse = object<EnrollResponse>({
  node: id,
  protocol: whole(PROTOCOL, PROTOCOL),
});

type Call<Request, Response> = {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  request: Shape<Request>;
  response: Shape<Response>;
};
const call = <Request, Response>(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  request: Shape<Request>,
  response: Shape<Response>,
): Call<Request, Response> => ({ method, path, request, response });

/** Every call that needs a session, and `hello`, which begins one. */
export const calls = {
  hello: call(
    'POST',
    'hello',
    object<HelloRequest>({ protocols, ...state }),
    object<HelloResponse>({
      protocol: whole(PROTOCOL, PROTOCOL),
      session: id,
      filled: flag,
      ...state,
    }),
  ),
  changes: call(
    'POST',
    'changes',
    object<ChangesRequest>({
      after: cut,
      rejected: positions,
      seenTo: count,
    }),
    object<ChangesResponse>({
      ...page,
      ask: count,
      time: count,
      seen: list(object<DeviceUse>({ device: id, time: count }), MAX_USES),
      seenTo: count,
    }),
  ),
  push: call(
    'POST',
    'push',
    object<PushRequest>({ after: cut, ...page, answers: count }),
    object<PushResponse>({ processed: cut }),
  ),
  all: call(
    'GET',
    'all',
    object<AllRequest>({ cursor: nullable(cursor) }),
    object<AllPage>({
      devices: list(deviceRecord),
      removed: object({
        devices: list(id),
        collections: list(id),
        cleared: list(object<ClearedMark>(clearedFields)),
      }),
      revisions: list(revision),
      refused: list(refused),
      next: nullable(cursor),
    }),
  ),
  merge: call(
    'POST',
    'merge',
    object<MergePage>({
      home: position,
      entries: list(otherEntry),
      rejected: positions,
      revisions: list(revision),
    }),
    nothing,
  ),
  resume: call(
    'POST',
    'resume',
    object<ResumeRequest>({ home: position, facade: cut, runs, salt }),
    nothing,
  ),
  getTls: call(
    'GET',
    'tls',
    nothing,
    object<TlsStatus>({
      state: oneOf('none', 'pending', 'ready', 'failed'),
      name: nullable(dnsName),
      chain: nullable(tlsText),
      keyPin: nullable(text(/^[A-Za-z0-9+/]{43}=$/)),
      notAfter: nullable(count),
      error: nullable(text(/^[A-Za-z]{1,64}$/)),
      nextTry: nullable(count),
    }),
  ),
  putTls: call(
    'PUT',
    'tls',
    object<PutTlsRequest>({
      name: dnsName,
      key: tlsText,
      mode: oneOf('production', 'staging'),
    }),
    nothing,
  ),
};

export type CallName = keyof typeof calls;
export type RequestOf<Name extends CallName> = ReturnType<
  (typeof calls)[Name]['request']
>;
export type ResponseOf<Name extends CallName> = ReturnType<
  (typeof calls)[Name]['response']
>;

export function callFor(method: string, path: string): CallName | null {
  for (const name of Object.keys(calls) as CallName[]) {
    if (calls[name].method === method && calls[name].path === path) return name;
  }
  return null;
}
