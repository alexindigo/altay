import type { Person, RemovePerson } from '../../../src/admin/types.ts';

/** Someone whose view says something: a member, best with a device. */
export function exampleMember(people: Person[]): Person | null {
  const members = people.filter(({ role }) => role === 'member');
  return members.find(({ devices }) => devices > 0) ?? members[0] ?? null;
}

/** The choices of the form, one for each shared collection: empty, or `<collection> <new owner>`. */
export function handOverOf(values: string[]): RemovePerson['handOver'] {
  return values.filter(Boolean).map((value) => {
    const [collection, owner] = value.split(' ');
    return { collection, owner };
  });
}
