// QR codes, by ISO/IEC 18004: text as bytes, with enough correction that 15% of the code can be hidden (level M), in
// the smallest size that has room. Only what the pages need. A test reads the codes back with another program.

/** Up to version 12: 287 bytes. */
const BLOCKS: { total: number; correction: number; blocks: number }[] = [
  // All codewords, those for correction in each block, and the number of blocks. Table 9, level M.
  { total: 26, correction: 10, blocks: 1 },
  { total: 44, correction: 16, blocks: 1 },
  { total: 70, correction: 26, blocks: 1 },
  { total: 100, correction: 18, blocks: 2 },
  { total: 134, correction: 24, blocks: 2 },
  { total: 172, correction: 16, blocks: 4 },
  { total: 196, correction: 18, blocks: 4 },
  { total: 242, correction: 22, blocks: 4 },
  { total: 292, correction: 22, blocks: 5 },
  { total: 346, correction: 26, blocks: 5 },
  { total: 404, correction: 30, blocks: 5 },
  { total: 466, correction: 22, blocks: 8 },
];

/** Annex E, for versions 2 to 12: the middles of the small squares. */
const ALIGNMENT = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
];

/** The text is too long for a code that a phone reads easily. */
export class TooLongError extends Error {
  override name = 'TooLongError';
}

/** The rows of the code from top to bottom, `true` for dark. Without the quiet zone. */
export function encodeQr(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version =
    BLOCKS.findIndex((_, index) => bytes.length <= capacity(index + 1)) + 1;
  if (version === 0) throw new TooLongError();
  const bits = placeable(withCorrection(dataOf(bytes, version), version));
  return bestOf(MASKS.map((_, mask) => draw(version, bits, mask)));
}

const countBits = (version: number) => version < 10 ? 8 : 16;

function dataWords(version: number): number {
  const { total, correction, blocks } = BLOCKS[version - 1];
  return total - correction * blocks;
}

/** How many bytes of text fit: without the 4 bits of the mode and those of the length. */
function capacity(version: number): number {
  return Math.floor((dataWords(version) * 8 - 4 - countBits(version)) / 8);
}

// The bytes

/** The mode, the length, the text, and then the filling that the standard asks for. */
function dataOf(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const add = (value: number, length: number) => {
    for (let bit = length - 1; bit >= 0; bit--) bits.push(value >> bit & 1);
  };
  add(0b0100, 4);
  add(bytes.length, countBits(version));
  for (const byte of bytes) add(byte, 8);
  const room = dataWords(version) * 8;
  add(0, Math.min(4, room - bits.length));
  add(0, (8 - bits.length % 8) % 8);
  for (let filling = 0xec; bits.length < room; filling ^= 0xec ^ 0x11) {
    add(filling, 8);
  }
  return Array.from(
    { length: room / 8 },
    (_, index) =>
      bits.slice(index * 8, index * 8 + 8)
        .reduce((value, bit) => value << 1 | bit, 0),
  );
}

/** Multiplication in the field of 256 elements with x^8 + x^4 + x^3 + x^2 + 1. */
function multiply(a: number, b: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit--) {
    product = product << 1 ^ (product >> 7) * 0x11d;
    product ^= (b >> bit & 1) * a;
  }
  return product;
}

/** The factors of (x - 1)(x - 2)(x - 4)..., without the first, which is 1. */
function generator(degree: number): number[] {
  let factors = [1];
  for (let step = 0, root = 1; step < degree; step++) {
    const next = [...factors, 0];
    factors.forEach((factor, index) =>
      next[index + 1] ^= multiply(factor, root)
    );
    factors = next;
    root = multiply(root, 2);
  }
  return factors.slice(1);
}

function correctionOf(block: number[], factors: number[]): number[] {
  const rest = factors.map(() => 0);
  for (const word of block) {
    const lead = word ^ rest.shift()!;
    rest.push(0);
    factors.forEach((factor, index) => rest[index] ^= multiply(factor, lead));
  }
  return rest;
}

/** The first blocks are one word shorter when the words cannot be shared equally. Then all are mixed. */
function withCorrection(data: number[], version: number): number[] {
  const { correction, blocks: count } = BLOCKS[version - 1];
  const factors = generator(correction);
  const short = Math.floor(data.length / count);
  const longer = data.length % count;
  const blocks: number[][] = [];
  for (let start = 0, index = 0; index < count; index++) {
    const length = short + (index >= count - longer ? 1 : 0);
    blocks.push(data.slice(start, start + length));
    start += length;
  }
  const mixed = (parts: number[][]) =>
    parts.at(-1)!.flatMap((_, place) =>
      parts.flatMap((part) => place < part.length ? [part[place]] : [])
    );
  return [
    ...mixed(blocks),
    ...mixed(blocks.map((block) => correctionOf(block, factors))),
  ];
}

const placeable = (words: number[]) =>
  words.flatMap((word) =>
    [7, 6, 5, 4, 3, 2, 1, 0].map((bit) => (word >> bit & 1) === 1)
  );

// The picture

const MASKS: ((row: number, column: number) => boolean)[] = [
  (row, column) => (row + column) % 2 === 0,
  (row) => row % 2 === 0,
  (_, column) => column % 3 === 0,
  (row, column) => (row + column) % 3 === 0,
  (row, column) => (Math.floor(row / 2) + Math.floor(column / 3)) % 2 === 0,
  (row, column) => row * column % 2 + row * column % 3 === 0,
  (row, column) => (row * column % 2 + row * column % 3) % 2 === 0,
  (row, column) => ((row + column) % 2 + row * column % 3) % 2 === 0,
];

/** Where nothing is yet, the text goes. */
type Draft = (boolean | null)[][];

function draw(version: number, bits: boolean[], mask: number): boolean[][] {
  const size = version * 4 + 17;
  const draft: Draft = Array.from(
    { length: size },
    () => Array(size).fill(null),
  );
  drawPatterns(draft, version);
  drawFormat(draft, mask);
  if (version >= 7) drawVersion(draft, version);
  fill(draft, bits, MASKS[mask]);
  return draft as boolean[][];
}

/** Squares inside each other. `rings` says which of them are dark, from the middle. */
function drawSquare(
  draft: Draft,
  [row, column]: [number, number],
  rings: boolean[],
): void {
  const reach = rings.length - 1;
  for (let down = -reach; down <= reach; down++) {
    for (let right = -reach; right <= reach; right++) {
      const line = draft[row + down];
      if (line?.[column + right] === undefined) continue;
      line[column + right] = rings[Math.max(Math.abs(down), Math.abs(right))];
    }
  }
}

function drawPatterns(draft: Draft, version: number): void {
  const size = draft.length;
  const far = size - 4;
  for (const place of [[3, 3], [3, far], [far, 3]] as [number, number][]) {
    drawSquare(draft, place, [true, true, false, true, false]);
  }
  for (const row of ALIGNMENT[version - 1]) {
    for (const column of ALIGNMENT[version - 1]) {
      // Not over the three large ones.
      if (draft[row][column] !== null) continue;
      drawSquare(draft, [row, column], [true, false, true]);
    }
  }
  // Last, because the small squares lie on these lines and fit into them.
  for (let at = 8; at < size - 8; at++) {
    draft[6][at] ??= at % 2 === 0;
    draft[at][6] ??= at % 2 === 0;
  }
}

/** The remainder that lets a reader correct mistakes in `value`. */
function checked(value: number, length: number, divisor: number): number {
  let rest = value;
  for (let step = 0; step < length; step++) {
    rest = rest << 1 ^ (rest >> length - 1) * divisor;
  }
  return value << length | rest;
}

/** Level M is 0, so only the mask is in it. Twice, and beside it one place that is always dark. */
function drawFormat(draft: Draft, mask: number): void {
  const format = checked(mask, 10, 0x537) ^ 0x5412;
  const size = draft.length;
  for (let index = 0; index < 15; index++) {
    const isDark = (format >> index & 1) === 1;
    // Down the column beside the upper left square, over the line at 6, then to the left.
    if (index < 6) draft[index][8] = isDark;
    else if (index < 8) draft[index + 1][8] = isDark;
    else if (index === 8) draft[8][7] = isDark;
    else draft[8][14 - index] = isDark;
    if (index < 8) draft[8][size - 1 - index] = isDark;
    else draft[size - 15 + index][8] = isDark;
  }
  draft[size - 8][8] = true;
}

function drawVersion(draft: Draft, version: number): void {
  const bits = checked(version, 12, 0x1f25);
  const far = draft.length - 11;
  for (let index = 0; index < 18; index++) {
    const isDark = (bits >> index & 1) === 1;
    const [long, short] = [Math.floor(index / 3), far + index % 3];
    draft[long][short] = isDark;
    draft[short][long] = isDark;
  }
}

/** In columns of two from the right, up and down in turn. The line at 6 is left out. */
function fill(draft: Draft, bits: boolean[], mask: typeof MASKS[number]): void {
  const size = draft.length;
  let next = 0;
  let isUp = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let step = 0; step < size; step++) {
      const row = isUp ? size - 1 - step : step;
      for (const column of [right, right - 1]) {
        if (draft[row][column] !== null) continue;
        // A few places are left over at the end.
        draft[row][column] = (bits[next++] ?? false) !== mask(row, column);
      }
    }
    isUp = !isUp;
  }
}

// Which of the eight masks is the easiest to read (section 7.8.3)

function bestOf(codes: boolean[][][]): boolean[][] {
  const marks = codes.map(penalty);
  return codes[marks.indexOf(Math.min(...marks))];
}

function penalty(code: boolean[][]): number {
  const turned = code.map((_, column) => code.map((row) => row[column]));
  let marks = 0;
  for (const line of [...code, ...turned]) {
    const text = line.map((isDark) => isDark ? '1' : '0').join('');
    for (const [run] of text.matchAll(/0{5,}|1{5,}/g)) marks += run.length - 2;
    // What looks like one of the large squares.
    marks += 40 * [...text.matchAll(/(?=10111010000|00001011101)/g)].length;
  }
  for (let row = 1; row < code.length; row++) {
    for (let column = 1; column < code.length; column++) {
      const one = code[row][column];
      if (
        one === code[row - 1][column] && one === code[row][column - 1] &&
        one === code[row - 1][column - 1]
      ) marks += 3;
    }
  }
  const dark = code.flat().filter(Boolean).length / code.length ** 2;
  return marks + 10 * Math.floor(Math.abs(dark - 0.5) * 20);
}

/** The dark parts as one path for SVG, one unit for each place. `quiet`: the empty places around it. */
export function qrPath(code: boolean[][], quiet: number): string {
  return code.flatMap((line, row) =>
    line.flatMap((isDark, column) =>
      isDark ? [`M${column + quiet} ${row + quiet}h1v1h-1z`] : []
    )
  ).join('');
}
