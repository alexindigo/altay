// The built pages, a Home with invented data, and a browser.
import { createDevServer } from '../../../web/dev/server.ts';
import { type Chromium, type Page, startChromium } from './chromium.ts';

export type Start = { scenario: string; as?: string; hash: string };

export type World = {
  chromium: Chromium;
  /** Opens a page in a window of its own. */
  open(
    start: Start,
    options?: { phone?: boolean; dark?: boolean },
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
    const chromium = await startChromium();
    try {
      await work({
        chromium,
        async open({ scenario, as, hash }, options) {
          const page = await chromium.open(options);
          const query = new URLSearchParams({
            scenario,
            ...as && { as },
            hash,
          });
          await page.goto(`${base}/dev/start?${query}`);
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
