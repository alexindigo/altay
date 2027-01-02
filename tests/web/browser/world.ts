// The built pages, a Home with invented data, and a browser.
import { createDevServer } from '../../../web/dev/server.ts';
import {
  type Agent,
  type Chromium,
  HOME,
  type Page,
  startChromium,
  type View,
} from './chromium.ts';

export type Start = {
  scenario: string;
  as?: string;
  hash: string;
  /** Opened by the name of the home machine, and not as `127.0.0.1`, which no phone can open. */
  named?: boolean;
  agent?: Agent;
};

export type World = {
  chromium: Chromium;
  /** Opens a page in a window of its own. */
  open(
    start: Start,
    options?: View & { beforeLoad?: string },
  ): Promise<Page>;
};

export async function withWorld(
  work: (world: World) => Promise<void>,
): Promise<void> {
  const server = Deno.serve(
    { hostname: '127.0.0.1', port: 0, onListen: () => {} },
    createDevServer(),
  );
  const base = `http://127.0.0.1:${server.addr.port}`;
  try {
    const chromium = await startChromium(undefined, server.addr.port);
    try {
      await work({
        chromium,
        async open({ scenario, as, hash, named, agent }, options) {
          const page = await chromium.open({ ...options, agent });
          const query = new URLSearchParams({
            scenario,
            ...as && { as },
            hash,
          });
          const at = named ? `http://${HOME}` : base;
          await page.goto(`${at}/dev/start?${query}`);
          return page;
        },
      });
    } finally {
      await chromium.close();
    }
  } finally {
    await server.shutdown();
  }
}
