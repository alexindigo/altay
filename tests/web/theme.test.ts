import { assertEquals } from '@std/assert';
import { runInNewContext } from 'node:vm';
import { type Appearance, appearanceProblems } from './browser/appearance.ts';

const script = await Deno.readTextFile(
  new URL('../../web/public/theme.js', import.meta.url),
);

Deno.test('pre-paint assertions detect an initial wrong mode even when settled appearance is correct', () => {
  const correct: Appearance = {
    dark: true,
    scheme: 'dark',
    signedIn: true,
    canvas: 'rgb(0, 20, 52)',
    chrome: '#001638',
    header: 'rgb(0, 22, 56)',
  };
  assertEquals(appearanceProblems([correct], true), []);
  assertEquals(appearanceProblems([], true), [
    'No pre-paint appearance was observed',
  ]);
  const initialWrong = { ...correct, dark: false, scheme: 'light' };
  assertEquals(appearanceProblems([initialWrong, correct], true).length, 1);
  assertEquals(
    appearanceProblems([correct, { ...correct, canvas: 'white' }], true).length,
    1,
  );
  assertEquals(
    appearanceProblems([correct, { ...correct, header: 'white' }], true).length,
    1,
  );
  assertEquals(
    appearanceProblems([correct, { ...correct, chrome: '#ffffff' }], true)
      .length,
    1,
  );
});

/** The head script runs before a body or application exists. */
function theme(stored: string | null, dark: boolean, blocked = false) {
  const state = {
    dark: false,
    signedIn: false,
    style: { colorScheme: '' },
    content: '',
    stored,
  };
  let changed = () => {};
  const system = {
    matches: dark,
    addEventListener: (_event: string, listener: () => void) =>
      changed = listener,
  };
  const context = {
    matchMedia: () => system,
    document: {
      documentElement: {
        classList: {
          toggle: (_name: string, value: boolean) => state.dark = value,
        },
        toggleAttribute: (_name: string, value: boolean) =>
          state.signedIn = value,
        style: state.style,
      },
      querySelector: () => state,
    },
    localStorage: {
      getItem: () => {
        if (blocked) throw new Error('Storage blocked');
        return state.stored;
      },
      setItem: (_key: string, value: string) => {
        if (blocked) throw new Error('Storage blocked');
        state.stored = value;
      },
    },
    altayTheme: undefined as unknown as {
      current(): string;
      choose(value: string): void;
      surface(value: boolean): void;
    },
  };
  runInNewContext(script, context);
  return {
    state,
    owner: context.altayTheme,
    os(value: boolean) {
      system.matches = value;
      changed();
    },
  };
}

Deno.test('theme head script resolves first paint, malformed and blocked storage', () => {
  for (const stored of [null, 'garbage', 'system']) {
    const { state, owner } = theme(stored, true);
    assertEquals([
      state.dark,
      state.style.colorScheme,
      state.content,
      owner.current(),
    ], [
      true,
      'dark',
      '#0b1728',
      'system',
    ]);
  }
  const blocked = theme(null, true, true);
  blocked.owner.choose('light');
  assertEquals(blocked.state.dark, false);
  blocked.os(true);
  assertEquals(blocked.state.dark, false);
  blocked.owner.choose('system');
  assertEquals(blocked.state.dark, true);
});

Deno.test('one theme owner follows System, preserves overrides and cleans up the signed-in surface', () => {
  const { state, owner, os } = theme('light', true);
  assertEquals(state.dark, false);
  owner.surface(true);
  assertEquals([state.signedIn, state.content], [true, '#ffffff']);
  owner.choose('dark');
  os(false);
  assertEquals([state.dark, state.content, state.stored], [
    true,
    '#001638',
    'dark',
  ]);
  owner.choose('system');
  assertEquals([state.dark, state.content, state.stored], [
    false,
    '#ffffff',
    'system',
  ]);
  os(true);
  assertEquals([state.dark, state.content], [true, '#001638']);
  owner.choose('invalid');
  assertEquals(owner.current(), 'system');
  owner.surface(false);
  assertEquals([state.signedIn, state.content], [false, '#0b1728']);
});
