import type { Api, Problem } from './api.ts';
import { problemOf } from './api.ts';
import { createStore } from './state.ts';
import type { SessionState, SignedIn } from '../../../src/admin/types.ts';

export type Session =
  | { state: 'starting' }
  | { state: 'unavailable'; problem: Problem }
  | SessionState;

export function createSession(call: () => Api['call']) {
  const store = createStore<Session>({ state: 'starting' });

  async function start(): Promise<void> {
    try {
      store.set(await call()('GET /session'));
    } catch (error) {
      store.set({ state: 'unavailable', problem: problemOf(error) });
    }
  }

  async function signIn(username: string, password: string): Promise<void> {
    store.set(await call()('POST /session', { body: { username, password } }));
  }

  async function signOut(): Promise<void> {
    await call()('DELETE /session');
    ended();
  }

  /** Also when Home says so in the middle of something. */
  function ended(): void {
    if (store.get().state === 'signed-in') store.set({ state: 'signed-out' });
  }

  /** After the first setup. */
  function begin(signedIn: SignedIn): void {
    store.set(signedIn);
  }

  /** After the own name was changed. */
  function rename(name: string): void {
    const now = store.get();
    if (now.state !== 'signed-in') return;
    store.set({ ...now, person: { ...now.person, name } });
  }

  return { store, start, signIn, signOut, ended, begin, rename };
}
