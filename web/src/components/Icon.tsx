// The only place that knows the icon set: Tabler Icons, outline. The build puts the few that are used into the bundle.
// Always decorative: the words beside an icon, or a label, say what is meant.

const names = {
  home: 'home',
  devices: 'devices',
  calendars: 'calendar',
  conflicts: 'git-fork',
  people: 'users',
  phone: 'device-mobile',
  laptop: 'device-laptop',
  ok: 'circle-check',
  warn: 'alert-triangle',
  info: 'info-circle',
  next: 'arrow-right',
  back: 'arrow-left',
  more: 'chevron-down',
  go: 'chevron-right',
  download: 'download',
  add: 'plus',
  copy: 'copy',
  server: 'cloud',
  book: 'address-book',
  tasks: 'list-check',
  lock: 'lock',
  clock: 'clock',
  backup: 'database-export',
  browser: 'browser',
  close: 'x',
  retry: 'refresh',
} as const;

declare global {
  interface ImportMeta {
    glob(
      files: string[],
      options: { eager: true; query: string; import: string },
    ): Record<string, string>;
  }
}

// Read by the build, so the list has to be written out here. A test compares it with the names above.
const files = import.meta.glob([
  '/node_modules/@tabler/icons/icons/outline/{home,devices,calendar,git-fork,users,device-mobile,device-laptop,circle-check,alert-triangle,info-circle,arrow-right,arrow-left,chevron-down,chevron-right,download,plus,copy,cloud,address-book,list-check,lock,clock,database-export,browser,x,refresh}.svg',
], { eager: true, query: '?raw', import: 'default' });

export type IconName = keyof typeof names;

/** The shapes inside the `svg` element of the file. */
function shapes(name: IconName): string {
  const file =
    files[`/node_modules/@tabler/icons/icons/outline/${names[name]}.svg`];
  if (!file) throw new Error(`The icon ${name} is not in the bundle`);
  return file.slice(file.indexOf('>', file.indexOf('<svg')) + 1)
    .replace(/<\/svg>\s*$/, '');
}

/** Arrows stand at the end of a line or a field. Empty room beside the drawing would add to the distance there. */
const drawnFromTo: Partial<Record<IconName, [number, number]>> = {
  more: [6, 18],
  go: [9, 15],
  next: [5, 19],
  back: [5, 19],
};

/** The whole square of the set, or for an arrow only its drawing, with half the width of the line on both sides. */
function viewBoxOf(name: IconName): string {
  const [from, to] = drawnFromTo[name] ?? [1, 23];
  return `${from - 1} 0 ${to - from + 2} 24`;
}

export function Icon(props: { name: IconName }) {
  return (
    <svg
      class='icon'
      viewBox={viewBoxOf(props.name)}
      aria-hidden='true'
      innerHTML={shapes(props.name)}
    />
  );
}
