// The four colors that the pages offer. Apps can choose any other.
import type { Color } from '../../../src/admin/types.ts';

export const colors: { name: string; value: Color; tone: string }[] = [
  { name: 'Lake blue', value: '#226cd3', tone: '' },
  { name: 'Pine', value: '#108176', tone: 'pine' },
  { name: 'Berry', value: '#ac468b', tone: 'berry' },
  { name: 'Amber', value: '#b96b16', tone: 'gold' },
];

/** The class of a known color, which fits both themes, or the color itself. */
export function dotLook(
  color: Color | null,
): { tone: string; custom: string | null } {
  const known = colors.find(({ value }) => value === color?.toLowerCase());
  if (known) return { tone: known.tone, custom: null };
  const custom = color && /^#[0-9a-f]{6}$/i.test(color) ? color : null;
  return { tone: '', custom };
}

/** The choices of the editor. A color that an app has set stays possible. */
export function colorChoices(
  present: Color | null,
): { name: string; value: Color }[] {
  const { custom } = dotLook(present);
  return custom
    ? [{ name: 'Chosen in an app', value: custom }, ...colors]
    : colors;
}
