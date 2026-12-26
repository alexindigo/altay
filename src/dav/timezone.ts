// The value of `calendar-timezone`.

/** RFC 4791, section 5.2.2: an iCalendar object with exactly one VTIMEZONE and nothing else. */
export function isTimezone(text: string): boolean {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '')
    .split('\n').map((line) => line.trim()).filter((line) => line !== '');
  const open: string[] = [];
  let zones = 0;
  let id = false;
  let rules = 0;
  for (const [at, line] of lines.entries()) {
    const [, word, rest] = /^([A-Za-z0-9-]+)(?:;[^:]*)?:(.*)$/.exec(line) ?? [];
    if (word === undefined) return false;
    const key = word.toUpperCase();
    const inside = open.join('/');
    if (key === 'BEGIN') {
      const name = rest.trim().toUpperCase();
      if (inside === '' && (name !== 'VCALENDAR' || at !== 0)) return false;
      if (inside === 'VCALENDAR' && name !== 'VTIMEZONE') return false;
      if (inside === 'VCALENDAR') zones++;
      if (name === 'STANDARD' || name === 'DAYLIGHT') rules++;
      open.push(name);
    } else if (key === 'END') {
      if (open.pop() !== rest.trim().toUpperCase()) return false;
    } else if (open.length === 0) return false;
    else if (key === 'TZID' && inside === 'VCALENDAR/VTIMEZONE') id = true;
  }
  return open.length === 0 && zones === 1 && id && rules > 0;
}
