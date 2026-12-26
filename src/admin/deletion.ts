// When competing versions are deleted, as the web pages show it.
import type { Deletion } from './types.ts';

/**
 * The earliest day. When all of them wait: for the public server if one does, because that comes before anything else.
 */
export function firstDeletion(all: readonly Deletion[]): Deletion {
  const days = all.flatMap(({ deletedAt }) => deletedAt ?? []);
  if (days.length > 0) return { deletedAt: Math.min(...days), waitsFor: null };
  const isServer = all.some(({ waitsFor }) => waitsFor === 'server');
  return { deletedAt: null, waitsFor: isServer ? 'server' : 'other-version' };
}
