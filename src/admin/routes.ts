// Every route of the web API: who may ask, what is sent, and what is done. The table in `types.ts` has the same
// order.
import type { Id } from '#altay/contract/ids.ts';
import type { Shape } from '#altay/net/shape.ts';
import {
  accessOf,
  changeCollection,
  createCollection,
  listCollections,
  removeCollection,
  replaceKey,
  share,
  stopSharing,
  viewCollection,
} from '#altay/store/admin/collections.ts';
import {
  listDevices,
  myDevices,
  pendingRemovals,
  renameDevice,
  viewDevice,
  viewMyDevice,
} from '#altay/store/admin/devices.ts';
import {
  checkUnreadable,
  dropRefused,
  historyPage,
  listConflicts,
  restoreVersion,
  viewItem,
  viewUnreadable,
} from '#altay/store/admin/items.ts';
import { listPeople, viewPerson } from '#altay/store/admin/people.ts';
import {
  acceptLoss,
  confirmRestore,
  finishReview,
  viewRecovery,
} from '#altay/store/admin/restores.ts';
import { browsersOf, endSession } from '#altay/store/admin/sessions.ts';
import { readSettings } from '#altay/store/admin/settings.ts';
import type { Database } from '#altay/store/database.ts';
import type { Administration, Visitor } from './administration.ts';
import { endedCookie, sessionCookie } from './browser.ts';
import type { Call, Route, RouteName } from './handler.ts';
import { isReady, viewOverview, viewServer } from './overview.ts';
import {
  checkServer,
  moveServer,
  pairServer,
  unpairServer,
} from './pairing.ts';
import { Refusal } from './refusal.ts';
import * as shapes from './shapes.ts';
import type {
  DeviceList,
  Recovery,
  Routes,
  Server,
  Surroundings,
} from './types.ts';
import { cleanColor, cleanName } from './values.ts';

type Run<Name extends RouteName, Asker> = (
  call: Call<Routes[Name]['request'], Asker>,
) => Promise<Routes[Name]['answer']>;

function anyone<Name extends RouteName>(
  shape: Shape<Routes[Name]['request']>,
  run: Run<Name, Visitor | null>,
): Route<Name> {
  return { who: 'anyone', creates: false, shape, run };
}

/** Whoever is signed in. `run` must use only what belongs to `visitor`. */
function person<Name extends RouteName>(
  shape: Shape<Routes[Name]['request']>,
  run: Run<Name, Visitor>,
): Route<Name> {
  return { ...anyone(shape, run as Run<Name, Visitor | null>), who: 'person' };
}

function admin<Name extends RouteName>(
  shape: Shape<Routes[Name]['request']>,
  run: Run<Name, Visitor>,
): Route<Name> {
  return { ...anyone(shape, run as Run<Name, Visitor | null>), who: 'admin' };
}

function creates<Name extends RouteName>(route: Route<Name>): Route<Name> {
  return { ...route, creates: true };
}

const { nothing } = shapes;

const look = <T>(
  { store }: Administration,
  work: (db: Database) => T | Promise<T>,
): Promise<T> => store.read((db) => Promise.resolve(work(db)));

function deviceList(home: Administration): Promise<DeviceList> {
  const { server, address, now } = home;
  return look(home, (db) => ({
    devices: listDevices(db),
    removals: pendingRemovals(db),
    ready: isReady(address, server.certificate(), now),
  }));
}

function serverOf({ server, address, now }: Administration): Server {
  return viewServer(server, address, now);
}

/** With what the page of one device has to know while it is being set up. */
async function devicePage<View extends { id: Id }>(
  home: Administration,
  view: (db: Database) => Promise<View>,
): Promise<View & Surroundings> {
  const link = home.server.link()?.state ?? 'none';
  const device = await look(home, view);
  return { ...device, link, profile: home.profiles.stateOf(device.id) };
}

/** `null` without a public server, and when its clock was never read. */
function clockDifference({ server }: Administration): number | null {
  return server.link()?.clockDifference ?? null;
}

function recovery(home: Administration): Promise<Recovery> {
  return look(
    home,
    (db) => viewRecovery(db, home.exchange.found(db), home.now),
  );
}

export const ROUTES: { readonly [Name in RouteName]: Route<Name> } = {
  'GET /session': anyone(nothing, async (call) => {
    const { home, visitor, client, encrypted, headers } = call;
    if (visitor !== null) {
      // The cookie lives on for as long as the pages are used.
      headers.set('set-cookie', sessionCookie(client.secret!, encrypted));
      return home.signedIn(visitor.person);
    }
    return { state: await home.isSetUp() ? 'signed-out' : 'setup' };
  }),
  'POST /session': creates(anyone(shapes.signIn, async (call) => {
    const { home, body, client, encrypted, headers } = call;
    const { secret, signedIn } = await home.signIn(body, client);
    headers.set('set-cookie', sessionCookie(secret, encrypted));
    return signedIn;
  })),
  'DELETE /session': person(nothing, async (call) => {
    const { home, visitor, encrypted, headers } = call;
    await home.signOut(visitor);
    headers.set('set-cookie', endedCookie(encrypted));
    return null;
  }),
  'POST /setup/code': anyone(shapes.setupCode, async ({ home, body }) => {
    await home.checkSetupCode(body.code);
    return null;
  }),
  'POST /setup': creates(anyone(shapes.setup, async (call) => {
    const { home, body, client, encrypted, headers } = call;
    const { secret, signedIn } = await home.setUp(body, client);
    headers.set('set-cookie', sessionCookie(secret, encrypted));
    return signedIn;
  })),

  'GET /my/devices': person(
    nothing,
    ({ home, visitor }) => look(home, (db) => myDevices(db, visitor.person.id)),
  ),
  'GET /my/devices/:device': person(
    nothing,
    ({ home, visitor, path: [device] }) =>
      devicePage(home, (db) => viewMyDevice(db, visitor.person.id, device)),
  ),
  'POST /my/devices/:device/setup': creates(
    person(
      nothing,
      ({ home, visitor, path: [device] }) =>
        home.setUpAgain(device, visitor.person.id),
    ),
  ),
  'POST /my/devices/:device/profile': creates(
    person(
      shapes.renewProfile,
      ({ home, visitor, body, path: [device] }) =>
        home.renewProfile(device, visitor.person.id, body),
    ),
  ),
  'DELETE /my/devices/:device/profile': person(
    nothing,
    async ({ home, visitor, path: [device] }) => {
      await home.endProfile(device, visitor.person.id);
      return null;
    },
  ),
  'GET /my/collections': person(
    nothing,
    ({ home, visitor }) => look(home, (db) => accessOf(db, visitor.person.id)),
  ),
  'PUT /my/password': person(
    shapes.newPassword,
    async ({ home, visitor, body }) => {
      await home.changeOwnPassword(visitor, body);
      return null;
    },
  ),
  'GET /my/sessions': person(
    nothing,
    ({ home, visitor: { person, session } }) =>
      look(home, (db) => browsersOf(db, person.id, session)),
  ),
  'DELETE /my/sessions/:browser': person(
    nothing,
    async ({ home, visitor: { person, session }, path: [browser] }) => {
      if (!await endSession(home.store, person.id, browser)) {
        throw new Refusal('not_found');
      }
      return await look(home, (db) => browsersOf(db, person.id, session));
    },
  ),

  'GET /overview': admin(
    nothing,
    ({ home }) =>
      look(
        home,
        (db) =>
          viewOverview(
            db,
            serverOf(home),
            home.exchange.found(db),
            home.store.isFull(),
          ),
      ),
  ),

  'GET /people': admin(nothing, ({ home }) => look(home, listPeople)),
  'POST /people': creates(admin(shapes.newPerson, async ({ home, body }) => {
    const id = await home.addPerson(body);
    return await look(home, (db) => viewPerson(db, id));
  })),
  'GET /people/:person': admin(
    nothing,
    ({ home, path: [id] }) => look(home, (db) => viewPerson(db, id)),
  ),
  'PATCH /people/:person': admin(
    shapes.personChange,
    async ({ home, visitor, body, path: [id] }) => {
      await home.changePerson(visitor, id, body);
      return await look(home, (db) => viewPerson(db, id));
    },
  ),
  'DELETE /people/:person': admin(
    shapes.removePerson,
    async ({ home, body, path: [id] }) => {
      await home.removePerson(id, body);
      return null;
    },
  ),

  'GET /devices': admin(nothing, ({ home }) => deviceList(home)),
  'POST /devices': creates(
    admin(shapes.newDevice, ({ home, body }) => home.addDevice(body)),
  ),
  'GET /devices/:device': admin(
    nothing,
    ({ home, path: [id] }) => devicePage(home, (db) => viewDevice(db, id)),
  ),
  'PATCH /devices/:device': admin(
    shapes.deviceChange,
    async ({ home, body, path: [id] }) => {
      await renameDevice(home.store, id, cleanName(body.name));
      return await devicePage(home, (db) => viewDevice(db, id));
    },
  ),
  'DELETE /devices/:device': admin(nothing, async ({ home, path: [id] }) => {
    await home.removeDevice(id);
    return await deviceList(home);
  }),
  'POST /devices/:device/setup': creates(
    admin(
      nothing,
      ({ home, path: [device] }) => home.setUpAgain(device, null),
    ),
  ),
  'POST /devices/:device/profile': creates(
    admin(
      shapes.renewProfile,
      ({ home, body, path: [device] }) => home.renewProfile(device, null, body),
    ),
  ),
  'DELETE /devices/:device/profile': admin(
    nothing,
    async ({ home, path: [device] }) => {
      await home.endProfile(device, null);
      return null;
    },
  ),

  'GET /collections': admin(nothing, ({ home }) => look(home, listCollections)),
  'POST /collections': creates(
    admin(shapes.newCollection, async ({ home, body }) => {
      const id = await createCollection(home.store, {
        ...body,
        name: cleanName(body.name),
        color: cleanColor(body.color),
      });
      return await look(home, (db) => viewCollection(db, id));
    }),
  ),
  'GET /collections/:id': admin(
    nothing,
    ({ home, path: [id] }) => look(home, (db) => viewCollection(db, id)),
  ),
  'PATCH /collections/:id': admin(
    shapes.collectionChange,
    async ({ home, body: { name, color }, path: [id] }) => {
      await changeCollection(home.store, id, {
        ...(name === undefined ? {} : { name: cleanName(name) }),
        ...(color === undefined ? {} : { color: cleanColor(color) }),
      });
      return await look(home, (db) => viewCollection(db, id));
    },
  ),
  'DELETE /collections/:id': admin(nothing, async ({ home, path: [id] }) => {
    await removeCollection(home.store, id);
    return null;
  }),
  'POST /collections/:id/key': admin(nothing, async ({ home, path: [id] }) => {
    await replaceKey(home.store, id);
    return await look(home, (db) => viewCollection(db, id));
  }),
  'PUT /collections/:id/shares/:person': admin(
    shapes.shareChange,
    async ({ home, body: { access }, path: [id, who] }) => {
      await share(home.store, id, who, access);
      return await look(home, (db) => viewCollection(db, id));
    },
  ),
  'DELETE /collections/:id/shares/:person': admin(
    nothing,
    async ({ home, path: [id, who] }) => {
      await stopSharing(home.store, id, who);
      return await look(home, (db) => viewCollection(db, id));
    },
  ),

  'GET /conflicts': admin(nothing, ({ home }) => look(home, listConflicts)),
  'GET /history': admin(
    nothing,
    ({ home, query }) =>
      look(home, (db) => historyPage(db, query.get('cursor'))),
  ),
  'GET /items/:item': admin(
    nothing,
    ({ home, path: [item] }) =>
      look(home, (db) => viewItem(db, item, clockDifference(home))),
  ),
  'POST /items/:item/restore': admin(
    shapes.restoreVersion,
    async ({ home, body, path: [item] }) => {
      const restored = await restoreVersion(home.store, item, body);
      return await look(
        home,
        (db) => viewItem(db, restored, clockDifference(home)),
      );
    },
  ),
  'DELETE /items/:item/refused/:version': admin(
    nothing,
    async ({ home, path: [item, version] }) => {
      await dropRefused(home.store, item, version);
      return null;
    },
  ),
  'GET /unreadable/:edit': admin(
    nothing,
    ({ home, path: [edit] }) => look(home, (db) => viewUnreadable(db, edit)),
  ),
  'POST /unreadable/:edit/checked': admin(
    nothing,
    async ({ home, path: [edit] }) => {
      await checkUnreadable(home.store, edit);
      return null;
    },
  ),

  'GET /server': admin(nothing, ({ home }) => Promise.resolve(serverOf(home))),
  'POST /server': creates(
    admin(shapes.pairServer, async ({ home, body }) => {
      await pairServer(home.server, body);
      return serverOf(home);
    }),
  ),
  'PUT /server/address': admin(shapes.serverAddress, async ({ home, body }) => {
    await moveServer(home.server, body.address);
    return serverOf(home);
  }),
  'POST /server/check': admin(nothing, async ({ home }) => {
    await checkServer(home.server);
    return serverOf(home);
  }),
  'DELETE /server': admin(shapes.removeServer, async ({ home, body }) => {
    await unpairServer(home.server, body);
    return serverOf(home);
  }),

  'GET /recovery': admin(nothing, ({ home }) => recovery(home)),
  'POST /recovery/accept-loss': admin(
    shapes.acceptLoss,
    async ({ home, body }) => {
      await acceptLoss(home.store, home.exchange, body.collections);
      return await recovery(home);
    },
  ),
  'POST /recovery/confirm': admin(nothing, async ({ home }) => {
    await confirmRestore(home.store, home.exchange);
    return await recovery(home);
  }),
  'POST /recovery/finish': admin(nothing, async ({ home }) => {
    await finishReview(home.store, home.exchange);
    return await recovery(home);
  }),

  'GET /settings': admin(nothing, ({ home }) => look(home, readSettings)),
  'PUT /settings': admin(shapes.settings, async ({ home, body }) => {
    await home.changeSettings(body);
    return await look(home, readSettings);
  }),
};
