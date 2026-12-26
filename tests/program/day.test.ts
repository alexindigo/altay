import { assertEquals } from '@std/assert';
import { twoPhones } from './phones.ts';
import { event, HomeFolder } from './setup.ts';

Deno.test('a day in the life of two phones', async () => {
  await using folder = new HomeFolder();
  const [one, two] = await twoPhones(folder);
  await folder.run(async (home) => {
    const both = async () => {
      await one.refresh(home);
      await two.refresh(home);
      assertEquals(one.titles(), two.titles());
      return one.titles();
    };
    assertEquals(await both(), {});
    assertEquals(await one.save(home, 'a.ics', event('a', 'Breakfast')), 201);
    assertEquals(await two.save(home, 'b.ics', event('b', 'Dentist')), 201);
    assertEquals(await both(), { 'a.ics': 'Breakfast', 'b.ics': 'Dentist' });

    // Both change the same event. The second one learns that its copy is old.
    assertEquals(await one.save(home, 'b.ics', event('b', 'At nine')), 204);
    assertEquals(await two.save(home, 'b.ics', event('b', 'At ten')), 412);
    await two.refresh(home);
    assertEquals(await two.save(home, 'b.ics', event('b', 'At ten')), 204);
    assertEquals(await both(), { 'a.ics': 'Breakfast', 'b.ics': 'At ten' });

    // A deletion does not take a newer edit with it.
    assertEquals(await one.save(home, 'a.ics', event('a', 'Brunch')), 204);
    assertEquals(await two.remove(home, 'a.ics'), 412);
    assertEquals(await one.remove(home, 'a.ics'), 204);
    assertEquals(await both(), { 'b.ics': 'At ten' });
    assertEquals([one.lists, two.lists], [1, 1]);
  });
});

Deno.test('after a restart phones list everything once and lose nothing', async () => {
  await using folder = new HomeFolder();
  const [one, two] = await twoPhones(folder);
  await folder.run(async (home) => {
    await one.save(home, 'a.ics', event('a', 'Breakfast'));
    await one.save(home, 'b.ics', event('b', 'Dentist'));
    await one.refresh(home);
    await two.refresh(home);
    await one.remove(home, 'a.ics');
  });
  await folder.run(async (home) => {
    for (const phone of [one, two, one, two]) await phone.refresh(home);
    assertEquals(two.titles(), { 'b.ics': 'Dentist' });
    assertEquals(one.titles(), two.titles());
    assertEquals([one.lists, two.lists], [2, 2]);
    assertEquals(await two.save(home, 'b.ics', event('b', 'Later')), 204);
  });
});
