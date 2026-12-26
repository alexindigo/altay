// Chromium has another name on every system. `ALTAY_BROWSER` is a name or a path, and wins.
const NAMES = [
  'chromium',
  'chromium-browser',
  'google-chrome-stable',
  'google-chrome',
];

export function chooseBrowser(
  setting: string | undefined,
  exists: (name: string) => boolean,
): string {
  const found = setting || NAMES.find(exists);
  if (found) return found;
  throw new Error(`no browser found: set ALTAY_BROWSER, or install Chromium`);
}

function isInPath(name: string): boolean {
  return (Deno.env.get('PATH') ?? '').split(':').some((folder) => {
    try {
      return Deno.statSync(`${folder}/${name}`).isFile;
    } catch {
      return false;
    }
  });
}

export function findBrowser(): string {
  return chooseBrowser(Deno.env.get('ALTAY_BROWSER'), isInPath);
}
