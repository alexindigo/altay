// The value of `calendar-timezone`.

/** Which component may be directly inside which. Rules have nothing inside. */
const INSIDE = new Map([
  ['', ['VCALENDAR']],
  ['VCALENDAR', ['VTIMEZONE']],
  ['VTIMEZONE', ['STANDARD', 'DAYLIGHT']],
]);

/** RFC 5545, section 3.6.5. */
const REQUIRED = new Map([
  ['VTIMEZONE', ['TZID']],
  ['STANDARD', ['DTSTART', 'TZOFFSETFROM', 'TZOFFSETTO']],
  ['DAYLIGHT', ['DTSTART', 'TZOFFSETFROM', 'TZOFFSETTO']],
]);

type Open = { name: string; names: Set<string>; parts: number };

/** RFC 4791, section 5.2.2: an iCalendar object with exactly one VTIMEZONE and nothing else. */
export function isTimezone(text: string): boolean {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '')
    .split('\n').map((line) => line.trim()).filter((line) => line !== '');
  const root: Open = { name: '', names: new Set(), parts: 0 };
  const open = [root];
  for (const line of lines) {
    const [, word, rest] = /^([A-Za-z0-9-]+)(?:;[^:]*)?:(.*)$/.exec(line) ?? [];
    if (word === undefined) return false;
    const key = word.toUpperCase();
    const value = rest.trim().toUpperCase();
    const current = open[open.length - 1];
    if (key === 'BEGIN') {
      if (!INSIDE.get(current.name)?.includes(value)) return false;
      current.parts++;
      open.push({ name: value, names: new Set(), parts: 0 });
    } else if (current === root) return false;
    else if (key !== 'END') current.names.add(key);
    else if (current.name !== value || !isComplete(current)) return false;
    else open.pop();
  }
  return open.length === 1 && root.parts === 1;
}

function isComplete({ name, names, parts }: Open): boolean {
  if (name === 'VCALENDAR' && parts !== 1) return false;
  if (name === 'VTIMEZONE' && parts === 0) return false;
  return (REQUIRED.get(name) ?? []).every((needed) => names.has(needed));
}
