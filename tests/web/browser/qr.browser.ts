// The codes, read back by a program that knows nothing of ours. It is no browser test, but it needs another program too.
import { assertEquals } from '@std/assert';
import { encodeQr } from '../../../web/src/client/qr.ts';
import { readCodes } from './qr-reader.ts';

/** A gray picture as `encodeQr` describes it, with the quiet zone. */
function pictureOf(code: boolean[][]): Uint8Array {
  const [scale, quiet] = [4, 4];
  const size = (code.length + 2 * quiet) * scale;
  const dots = new Uint8Array(size * size).fill(255);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const isDark = code[Math.floor(row / scale) - quiet]
        ?.[Math.floor(column / scale) - quiet];
      if (isDark) dots[row * size + column] = 0;
    }
  }
  const head = new TextEncoder().encode(`P5 ${size} ${size} 255\n`);
  return new Uint8Array([...head, ...dots]);
}

Deno.test('another program reads the codes, from the shortest to the longest address', async () => {
  const letters =
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~:/?#@!$&()*+,;=%';
  const texts = [
    'http://a/p/bdkm-rtwx-hjqs',
    'https://sync.vale.example:8443/p/bdkm-rtwx-hjqs',
    'http://[2001:db8:1234:5678:9abc:def0:1234:5678]:8080/p/bdkm-rtwx-hjqs',
    // As a browser says it. Other letters than these are never in an address.
    new URL('http://z\u00fcrich.example/p/bdkm-rtwx-hjqs').href,
    // Every length, so every size and every way to share the words between blocks.
    ...Array.from(
      { length: 287 },
      (_, length) =>
        Array.from(
          { length: length + 1 },
          (_, place) => letters[(place * 31 + length * 17) % letters.length],
        ).join(''),
    ),
  ];
  const folder = await Deno.makeTempDir();
  try {
    const files: string[] = [];
    for (const [index, text] of texts.entries()) {
      const file = `${folder}/${index}.pgm`;
      await Deno.writeFile(file, pictureOf(encodeQr(text)!));
      files.push(file);
    }
    const found = await readCodes(...files);
    const wrong = texts.filter((text, index) => found[index] !== text);
    assertEquals(wrong.map((text) => text.length), []);
    assertEquals(found.length, texts.length);
  } finally {
    await Deno.remove(folder, { recursive: true });
  }
});
