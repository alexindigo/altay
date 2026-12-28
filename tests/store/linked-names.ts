// Which names in a collection can change what apps see under one name: the same event under two names hides one (7.3).

export type NamedVersion = { name: string; uidTag: string | null };

/** `name`, and all names that share a UID with it, directly or through others. */
export function linkedNames(
  name: string,
  versions: Iterable<NamedVersion>,
): Set<string> {
  const all = [...versions];
  const names = new Set([name]);
  const uids = new Set<string>();
  for (let size = 0; size < names.size + uids.size;) {
    size = names.size + uids.size;
    for (const one of all) {
      const isLinked = names.has(one.name) ||
        one.uidTag !== null && uids.has(one.uidTag);
      if (!isLinked) continue;
      names.add(one.name);
      if (one.uidTag !== null) uids.add(one.uidTag);
    }
  }
  return names;
}
