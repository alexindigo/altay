import { For } from 'solid-js';
import type { DeviceKind } from '../../../src/admin/types.ts';
import { deviceApp } from '../client/format.ts';
import type { IconName } from './Icon.tsx';
import { Link } from './Link.tsx';
import { Row } from './Row.tsx';

export const deviceIcon: Record<DeviceKind, IconName> = {
  iphone: 'phone',
  mac: 'laptop',
  davx5: 'phone',
  thunderbird: 'laptop',
};

export type RosterDevice = {
  id: string;
  name: string;
  kind: DeviceKind;
  to: string;
  /** When it was last seen, in words. */
  seen: string;
  /** Whose it is. Left out where that is clear. */
  person?: string;
};

export function Roster(props: { devices: RosterDevice[] }) {
  return (
    <For each={props.devices} keyed={(device) => device.id}>
      {(device) => (
        <Row
          icon={deviceIcon[device().kind]}
          title={<Link to={device().to} style='inline'>{device().name}</Link>}
          note={device().person ?? deviceApp[device().kind]}
          value={device().person ? deviceApp[device().kind] : undefined}
          end={<time>{device().seen}</time>}
        />
      )}
    </For>
  );
}
