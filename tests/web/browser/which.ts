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

/** `path` as in the variable of that name. A folder without a name in it is left out. */
export function isInPath(name: string, path: string): boolean {
  return path.split(':').filter(Boolean).some((folder) => {
    try {
      const { isFile, mode } = Deno.statSync(`${folder}/${name}`);
      return isFile && ((mode ?? 0) & 0o111) !== 0;
    } catch {
      return false;
    }
  });
}

export function findBrowser(): string {
  return chooseBrowser(
    Deno.env.get('ALTAY_BROWSER'),
    (name) => isInPath(name, Deno.env.get('PATH') ?? ''),
  );
}
