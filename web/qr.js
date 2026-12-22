// Makes a QR code, so nobody has to type an address on a phone. Written here because the bank uses nothing from other
// websites. Only what's needed: up to 106 letters, the lowest error correction (it's on a screen, not on a dirty box)

// Version (size) 1 to 5: [data bytes, error correction bytes]
const SIZES = [[19, 7], [34, 10], [55, 15], [80, 20], [108, 26]];

// Counting in a world with 256 numbers (GF(256)): error correction needs it
const EXP = [];
const LOG = [];
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x = x < 128 ? x * 2 : (x * 2) ^ 0x11d;
}
const times = (a, b) => (a === 0 || b === 0 ? 0 : EXP[(LOG[a] + LOG[b]) % 255]);

// The bytes that let a camera repair a damaged code (Reed-Solomon): what's left after dividing by the generator
function correction(data, size) {
  let generator = [1];
  for (let i = 0; i < size; i++) {
    const next = [...generator, 0];
    generator.forEach((value, at) => { next[at + 1] ^= times(value, EXP[i]); });
    generator = next;
  }
  const rest = [...data, ...Array(size).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const first = rest[i];
    generator.forEach((value, at) => { rest[i + at] ^= times(value, first); });
  }
  return rest.slice(data.length);
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

// text -> rows of true (dark) and false. onlyMask: for the tests
export function qrCode(text, onlyMask) {
  const letters = [...new TextEncoder().encode(text)];
  const version = SIZES.findIndex(([room]) => letters.length + 2 <= room) + 1;
  if (version === 0) throw new Error('this text is too long for the QR code');
  const [room, repair] = SIZES[version - 1];

  // 0100 = bytes, how many, the bytes, 0000 = the end, then filled up
  let bits = `0100${letters.length.toString(2).padStart(8, '0')}${letters.map((byte) => byte.toString(2).padStart(8, '0')).join('')}0000`;
  bits = bits.slice(0, room * 8);
  const data = bits.match(/.{8}/g).map((byte) => parseInt(byte, 2));
  for (let filler = 0xec; data.length < room; filler ^= 0xec ^ 0x11) data.push(filler);
  const stream = [...data, ...correction(data, repair)].map((byte) => byte.toString(2).padStart(8, '0')).join('');

  // The fixed parts: three big squares, a small one, two dotted lines
  const size = 17 + version * 4;
  const cells = Array.from({ length: size }, () => Array(size).fill(null)); // null = still free
  const square = (row, column, half) => {
    for (let r = -half; r <= half; r++) {
      for (let c = -half; c <= half; c++) {
        const ring = Math.max(Math.abs(r), Math.abs(c));
        if (cells[row + r]?.[column + c] !== undefined) cells[row + r][column + c] = half === 4 ? ring !== 2 && ring !== 4 : ring !== 1;
      }
    }
  };
  for (const [row, column] of [[3, 3], [3, size - 4], [size - 4, 3]]) square(row, column, 4);
  if (version > 1) square(size - 7, size - 7, 2);
  for (let i = 8; i < size - 8; i++) cells[6][i] = cells[i][6] = i % 2 === 0;
  // Room for the format: which mask and which correction
  const format = (mask) => {
    const value = (0b01 << 3) | mask;
    let rest = value << 10;
    for (let bit = 14; bit >= 10; bit--) if (rest & (1 << bit)) rest ^= 0b10100110111 << (bit - 10);
    return ((value << 10) | rest) ^ 0b101010000010010;
  };
  const writeFormat = (target, mask) => {
    const value = format(mask);
    for (let i = 0; i < 15; i++) {
      const dark = ((value >> i) & 1) === 1;
      const near = i < 6 ? [i, 8] : i === 6 ? [7, 8] : i === 7 ? [8, 8] : i === 8 ? [8, 7] : [8, 14 - i];
      const far = i < 8 ? [8, size - 1 - i] : [size - 15 + i, 8];
      target[near[0]][near[1]] = target[far[0]][far[1]] = dark;
    }
    target[size - 8][8] = true;
  };
  writeFormat(cells, 0);
  const fixed = cells.map((row) => row.map((cell) => cell !== null));

  // The data goes up and down in columns of two, from the right. Column 6 is a dotted line
  let at = 0;
  let up = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const row = up ? size - 1 - i : i;
      for (const column of [right, right - 1]) if (!fixed[row][column]) cells[row][column] = stream[at++] === '1';
    }
    up = !up;
  }

  // A mask turns some cells around, so there are no big areas of one colour. The one with the fewest problems wins
  const masked = MASKS.map((turn, mask) => {
    const result = cells.map((row, r) => row.map((cell, c) => (fixed[r][c] ? cell : cell !== turn(r, c))));
    writeFormat(result, mask);
    return result;
  });
  if (onlyMask !== undefined) return masked[onlyMask];
  return masked.reduce((best, next) => (problems(next) < problems(best) ? next : best));
}

// What makes a code hard to read: long lines, squares of one colour, something like a big square, too dark or too light
function problems(cells) {
  const size = cells.length;
  let sum = 0;
  for (const lines of [cells, cells.map((_, i) => cells.map((row) => row[i]))]) {
    for (const line of lines) {
      const text = line.map((dark) => (dark ? '1' : '0')).join('');
      for (const run of text.match(/0{5,}|1{5,}/g) ?? []) sum += run.length - 2;
      for (let i = 0; i + 11 <= size; i++) if (['10111010000', '00001011101'].includes(text.slice(i, i + 11))) sum += 40;
    }
  }
  for (let r = 1; r < size; r++) for (let c = 1; c < size; c++) if (cells[r][c] === cells[r - 1][c] && cells[r][c] === cells[r][c - 1] && cells[r][c] === cells[r - 1][c - 1]) sum += 3;
  const dark = cells.flat().filter(Boolean).length / (size * size);
  return sum + Math.floor(Math.abs(dark * 100 - 50) / 5) * 10;
}

// As a picture. White edge around it, or a camera doesn't find it
export function qrPicture(text) {
  const cells = qrCode(text);
  const space = 'http://www.w3.org/2000/svg';
  const picture = document.createElementNS(space, 'svg');
  picture.setAttribute('viewBox', `-4 -4 ${cells.length + 8} ${cells.length + 8}`);
  picture.setAttribute('class', 'qr');
  picture.setAttribute('role', 'img');
  picture.setAttribute('aria-label', `QR code: ${text}`);
  const path = document.createElementNS(space, 'path');
  path.setAttribute('d', cells.flatMap((row, r) => row.map((dark, c) => (dark ? `M${c} ${r}h1v1h-1z` : ''))).join(''));
  picture.append(path);
  return picture;
}
