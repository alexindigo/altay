// The requests of `types.ts`, checked. A wrong shape is a mistake of the page. A value that cannot be used is found
// later, and named.
import {
  BadShape,
  list,
  nullable,
  object,
  oneOf,
  type Shape,
  text,
} from '#altay/net/shape.ts';
import type {
  AcceptLoss,
  CollectionChange,
  DeviceChange,
  NewCollection,
  NewDevice,
  NewPassword,
  NewPerson,
  PairServer,
  PersonChange,
  RemovePerson,
  RemoveServer,
  RenewProfile,
  RestoreVersion,
  ServerAddress,
  Settings,
  Setup,
  SetupCode,
  ShareChange,
  SignIn,
} from './types.ts';

/** Any text. What it may be is said later. */
const any = text(/^/);
const access = oneOf('read', 'write');
const contents = oneOf('events', 'tasks', 'contacts');

/** A field that can be missing. */
const optional = <T>(shape: Shape<T>): Shape<T | undefined> => (value) =>
  value === undefined ? undefined : shape(value);

export const nothing: Shape<null> = () => null;
export const signIn = object<SignIn>({ username: any, password: any });
export const setupCode = object<SetupCode>({ code: any });
export const setup = object<Setup>({
  code: any,
  person: object({ name: any, username: any, password: any }),
  calendar: object({ name: any, color: any }),
});
export const newPassword = object<NewPassword>({ current: any, next: any });
export const newPerson = object<NewPerson>({
  name: any,
  username: any,
  password: nullable(any),
});
export const personChange = object<PersonChange>({
  name: optional(any) as Shape<string>,
  password: optional(any) as Shape<string>,
});
export const removePerson = object<RemovePerson>({
  handOver: list(object({ collection: any, owner: any })),
});
export const newDevice = object<NewDevice>({
  person: any,
  name: optional(any) as Shape<string>,
  kind: oneOf('iphone', 'mac', 'davx5', 'thunderbird'),
});
export const renewProfile = object<RenewProfile>({ password: any });
export const deviceChange = object<DeviceChange>({ name: any });
export const newCollection = object<NewCollection>({
  name: any,
  color: any,
  owner: any,
  contents,
});
export const collectionChange = object<CollectionChange>({
  name: optional(any) as Shape<string>,
  color: optional(any) as Shape<string>,
});
export const shareChange = object<ShareChange>({ access });
export const restoreVersion = object<RestoreVersion>({
  version: any,
  seen: list(any),
});
export const pairServer = object<PairServer>({ code: any, address: any });
export const serverAddress = object<ServerAddress>({ address: any });
const yesOrNo: Shape<boolean> = (value) => {
  if (typeof value !== 'boolean') throw new BadShape();
  return value;
};
export const removeServer = object<RemoveServer>({ exposed: yesOrNo });
/** Which numbers are days is said later. */
const number: Shape<number> = (value) => {
  if (typeof value !== 'number') throw new BadShape();
  return value;
};
export const settings = object<Settings>({ conflictDays: number });
export const acceptLoss = object<AcceptLoss>({ collections: list(any) });
