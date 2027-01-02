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

// Trusted local outline shapes from the approved Ridgeline sheet. Never user content.
const marks = {
  'ridge-overview':
    '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  'ridge-devices':
    '<path d="M9 18H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v1M6 21h4"/><rect x="12" y="9" width="10" height="12" rx="2"/><path d="M16 12h2"/>',
  'ridge-cal':
    '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4m8-4v4m-8 7h2m4 0h2"/>',
  'ridge-people':
    '<circle cx="9" cy="7" r="4"/><path d="M2 21v-2q0-5 7-5t7 5v2M16 4q6 3 0 7m2 4q4 1 4 6"/>',
  'ridge-fork':
    '<circle cx="6" cy="5" r="2.6"/><circle cx="18" cy="5" r="2.6"/><circle cx="12" cy="19" r="2.6"/><path d="M6 8q0 5 6 5t6-5m-6 5v3"/>',
  'ridge-down': '<path d="m6 9 6 6 6-6"/>',
  'ridge-warn':
    '<path d="M10.2 4q1.8-3 3.6 0L22 18q1.3 2.7-2 2.7H4Q.7 20.7 2 18Z"/><path d="M12 9v5m0 3v.1"/>',
  'ridge-refresh':
    '<path d="M21 10A9 9 0 0 0 5 6L3 9m0-6v6h6m-6 5a9 9 0 0 0 16 4l2-3m0 6v-6h-6"/>',
  'ridge-arrow': '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  'ridge-ok': '<path d="m4.5 12 5 5 10-11"/>',
  'ridge-xmark': '<path d="M6 6l12 12m0-12L6 18"/>',
  'ridge-right': '<path d="m9 6 6 6-6 6"/>',
  'ridge-phone':
    '<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 19h2"/>',
  'ridge-laptop':
    '<rect x="4" y="4" width="16" height="13" rx="1.5"/><path d="M2 20h20"/>',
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

export type IconName = keyof typeof names | keyof typeof marks;

/** The shapes inside the `svg` element of the file. */
function shapes(name: IconName): string {
  if (name in marks) return marks[name as keyof typeof marks];
  const file = files[
    `/node_modules/@tabler/icons/icons/outline/${
      names[name as keyof typeof names]
    }.svg`
  ];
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
  if (name in marks) return '0 0 24 24';
  const [from, to] = drawnFromTo[name] ?? [1, 23];
  return `${from - 1} 0 ${to - from + 2} 24`;
}

export function Icon(props: { name: IconName }) {
  return (
    <svg
      class={props.name.startsWith('ridge-') ? 'icon ridge-icon' : 'icon'}
      viewBox={viewBoxOf(props.name)}
      aria-hidden='true'
      innerHTML={shapes(props.name)}
    />
  );
}
