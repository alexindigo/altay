/** All files below a folder, as paths from there. */
export function walkSync(root: URL, at = ''): string[] {
  const folder = new URL(at.replaceAll('#', '%23'), root);
  return [...Deno.readDirSync(folder)].flatMap(({ name, isDirectory }) =>
    isDirectory ? walkSync(root, `${at}${name}/`) : [at + name]
  );
}
