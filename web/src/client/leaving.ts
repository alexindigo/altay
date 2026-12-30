// Whether the browser has to ask before the page is gone, with everything that is only on it. An address of another app
// opens that app, and the page stays. But the browser takes it for leaving like any other address.

/** The browser makes a page of these. `intent:` is for an app, but has a page for those who do not have the app. */
const PAGES = /^(https?|about|blob|data|file|intent|javascript):$/;

export function opensApp(address: string): boolean {
  return URL.canParse(address) && !PAGES.test(new URL(address).protocol);
}

/**
 * `guarded`: whether something would be lost. `go`: sends the browser to an address, and has asked `mustAsk` when it
 * returns. So nothing that comes later, such as closing the page, can pass for the app.
 */
export function createLeaving(
  { guarded, go }: { guarded(): boolean; go(address: string): void },
) {
  let opening = false;

  function openApp(address: string): void {
    opening = true;
    try {
      go(address);
    } finally {
      opening = false;
    }
  }

  return { openApp, mustAsk: () => !opening && guarded() };
}
