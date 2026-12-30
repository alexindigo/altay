// A phone that keeps a copy of one calendar, as apps do: it asks for changes, and fetches what is new.
import { type Part, partsOf, valueOf } from '../dav/harness.ts';
import { parseXml } from '#altay/dav/xml.ts';
import { addPerson, type Login, newCollection } from './people.ts';
import { type Home, type HomeFolder, ICS } from './setup.ts';

/** Where an app sends its requests. */
export type Node = Pick<Home, 'send'>;

type Copy = { etag: string; body: string };

export class Phone {
  readonly items = new Map<string, Copy>();
  /** How often it had to list everything. */
  lists = 0;
  #token: string | null = null;

  constructor(readonly login: Login, readonly calendar: string) {}

  /** After a failure it asks again for the same changes. */
  async refresh(home: Node): Promise<void> {
    const before = this.#token;
    try {
      await this.#refresh(home);
    } catch (error) {
      this.#token = before;
      throw error;
    }
  }

  async #refresh(home: Node): Promise<void> {
    let parts = await this.#changes(home, this.#token ?? '');
    if (parts === 'invalid-token') {
      this.#token = null;
      parts = await this.#changes(home, '');
      if (parts === 'invalid-token') throw new Error('no list');
    }
    const seen = new Set<string>();
    for (const part of parts) {
      seen.add(part.href);
      if (part.status !== null) this.items.delete(part.href);
      else await this.#fetch(home, part.href, valueOf(part, 'getetag')!);
    }
    if (!this.#wasFull) return;
    for (const href of this.items.keys()) {
      if (!seen.has(href)) this.items.delete(href);
    }
  }

  #wasFull = false;

  async #changes(home: Node, token: string): Promise<Part[] | 'invalid-token'> {
    this.#wasFull = token === '';
    if (this.#wasFull) this.lists++;
    const answer = await home.send('REPORT', this.calendar, {
      person: this.login,
      headers: { 'content-type': 'application/xml' },
      body: `<sync-collection xmlns="DAV:"><sync-token>${token}</sync-token>` +
        '<sync-level>1</sync-level><prop><getetag/></prop></sync-collection>',
    });
    const text = await answer.text();
    if (answer.status === 403) return 'invalid-token';
    if (answer.status !== 207) throw new Error(`status ${answer.status}`);
    this.#token = /<d:sync-token>([^<]+)</.exec(text)![1];
    const { status, headers } = answer;
    return partsOf({ status, headers, text, xml: parseXml(text) });
  }

  async #fetch(home: Node, href: string, etag: string): Promise<void> {
    if (this.items.get(href)?.etag === etag) return;
    const answer = await home.send('GET', href, { person: this.login });
    const body = await answer.text();
    if (answer.status !== 200) throw new Error(`status ${answer.status}`);
    this.items.set(href, { etag: answer.headers.get('etag')!, body });
  }

  /** Saves an event as new, or over the copy that this phone has. Returns the status. */
  async save(home: Node, name: string, body: string): Promise<number> {
    const href = this.calendar + name;
    const old = this.items.get(href);
    const answer = await home.send('PUT', href, {
      person: this.login,
      body,
      headers: {
        ...ICS,
        ...(old ? { 'if-match': old.etag } : { 'if-none-match': '*' }),
      },
    });
    await answer.body?.cancel();
    const etag = answer.headers.get('etag');
    if (etag !== null) this.items.set(href, { etag, body });
    return answer.status;
  }

  async remove(home: Node, name: string): Promise<number> {
    const href = this.calendar + name;
    const answer = await home.send('DELETE', href, {
      person: this.login,
      headers: { 'if-match': this.items.get(href)!.etag },
    });
    await answer.body?.cancel();
    if (answer.status === 204) this.items.delete(href);
    return answer.status;
  }

  /** What the person sees, by the name of the item. */
  titles(): Record<string, string> {
    return Object.fromEntries(
      [...this.items].map(([href, { body }]) => [
        href.slice(this.calendar.length),
        /^SUMMARY:(.*)$/m.exec(body)![1].trim(),
      ]).sort(),
    );
  }
}

/** One person with two phones and one calendar. */
export async function twoPhones(folder: HomeFolder): Promise<[Phone, Phone]> {
  const calendar = newCollection('calendar', 'Family', ['VEVENT']);
  const logins = await folder.prepare((store) =>
    addPerson(store, 'anna', [calendar], 2)
  );
  const path = `/dav/calendars/anna/${calendar.path}/`;
  return [new Phone(logins[0], path), new Phone(logins[1], path)];
}
