// What a version tag means: whether it fits the version in deno.json, and what the image is then called.
//   git tag --list | deno run --allow-read plan.ts v1.2.3     for this tag
//   git tag --list | deno run --allow-read plan.ts names v1.2.3     only the names of its image
//   deno run --allow-read plan.ts                             a rehearsal, which publishes nothing
//   deno run --allow-read plan.ts notes                       what CHANGELOG.md says about this version
import metadata from '../../deno.json' with { type: 'json' };

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** The heading of what no version has yet. */
export const UNRELEASED = 'Unreleased';

/** `null` for a tag that is not a version. */
function numbersOf(tag: string): number[] | null {
  const found = tag.startsWith('v') ? VERSION.exec(tag.slice(1)) : null;
  return found && found.slice(1).map(Number);
}

function compare(a: number[], b: number[]): number {
  const at = a.findIndex((number, i) => number !== b[i]);
  return at === -1 ? 0 : a[at] - b[at];
}

/** The version is written in deno.json, and the tag only repeats it. */
export function requireFit(tag: string, version: string): void {
  if (numbersOf(tag) === null) {
    throw new Error(`${tag} is not a version tag such as v1.2.3`);
  }
  if (tag !== `v${version}`) {
    throw new Error(`the tag is ${tag}, but deno.json has ${version}`);
  }
}

/**
 * The names of the image, the full version first. `1.2`, `1` and `latest` only ever move forward: a correction of an
 * older version does not take them from a newer one. There is no `0`, because 0.2 may be very different from 0.1.
 */
export function imageTags(tag: string, all: string[]): string[] {
  if (!all.includes(tag)) throw new Error(`there is no tag ${tag} any more`);
  const own = numbersOf(tag)!;
  const isNewest = (same: number) =>
    all.map(numbersOf).every((other) =>
      other === null ||
      own.slice(0, same).some((number, i) => number !== other[i]) ||
      compare(own, other) >= 0
    );
  const [major, minor] = own;
  return [
    own.join('.'),
    ...(isNewest(2) ? [`${major}.${minor}`] : []),
    ...(major > 0 && isNewest(1) ? [`${major}`] : []),
    ...(isNewest(0) ? ['latest'] : []),
  ];
}

/** The text below `## <heading>`, with or without a date behind it. */
export function notesFor(changelog: string, heading: string): string {
  const sections = changelog.split(/^## /m).slice(1);
  const section = sections.find((one) =>
    one.split('\n', 1)[0].split(' ', 1)[0] === heading
  );
  const text = section?.split('\n').slice(1).join('\n').trim();
  if (!text) throw new Error(`CHANGELOG.md says nothing about ${heading}`);
  return text;
}

async function givenTags(): Promise<string[]> {
  return (await new Response(Deno.stdin.readable).text()).split('\n');
}

async function main([what, tag]: string[]): Promise<void> {
  const { version } = metadata;
  if (what === 'names') {
    requireFit(tag, version);
    return console.log(imageTags(tag, await givenTags()).join(' '));
  }
  const changelog = await Deno.readTextFile(
    new URL('../../CHANGELOG.md', import.meta.url),
  );
  if (what === 'notes') {
    const isReleased = new RegExp(`^## ${RegExp.escape(version)}\\b`, 'm');
    const heading = isReleased.test(changelog) ? version : UNRELEASED;
    return console.log(notesFor(changelog, heading));
  }
  let tags = ['rehearsal'];
  if (what !== undefined) {
    requireFit(what, version);
    notesFor(changelog, version);
    tags = imageTags(what, await givenTags());
  }
  console.log(`version=${version}\ntags=${tags.join(' ')}`);
}

if (import.meta.main) {
  try {
    await main(Deno.args);
  } catch (error) {
    console.error(`release: ${(error as Error).message}`);
    Deno.exit(1);
  }
}
