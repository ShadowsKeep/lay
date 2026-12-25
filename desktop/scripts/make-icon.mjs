// Draws icon.png without any image library: the mark of the title row (ui/src/frame/TitleRow.tsx) in blue on a dark tile.
// `tauri icon icon.png` makes the sizes. The same drawing is in ui/public/icon.svg and vscode/media/icon.png.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const SIZE = 1024;
const TILE = [25, 26, 27];
const BLUE = [57, 148, 188];
const pixels = Buffer.alloc(SIZE * SIZE * 4);

// The mark is drawn on a field of 24 by 24, which takes 72% of the tile.
const UNIT = (SIZE * 0.72) / 24;
const at = (n) => SIZE * 0.14 + n * UNIT;
const HALF_LINE = 1.2 * UNIT;
const boxes = [
  [3, 3, 7, 6],
  [3, 15, 7, 6],
  [14, 15, 7, 6],
];
const lines = [
  [6.5, 9, 6.5, 15],
  [10, 6, 17.5, 6],
  [17.5, 6, 17.5, 15],
];

// Distance from (x, y) to the edge of a box with round corners: below 0 is inside.
function toBox(x, y, left, top, width, height, corner) {
  const qx = Math.abs(x - left - width / 2) - (width / 2 - corner);
  const qy = Math.abs(y - top - height / 2) - (height / 2 - corner);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - corner;
}

// Distance from (x, y) to the line from a to b.
function toLine(x, y, ax, ay, bx, by) {
  const [dx, dy] = [bx - ax, by - ay];
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

// 1 inside, 0 outside, a one pixel ramp on the edge.
const cover = (distance) => Math.max(0, Math.min(1, 0.5 - distance));

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const [px, py] = [x + 0.5, y + 0.5];
    const mark = Math.min(
      ...boxes.map(([l, t, w, h]) => Math.abs(toBox(px, py, at(l), at(t), w * UNIT, h * UNIT, UNIT))),
      ...lines.map(([ax, ay, bx, by]) => toLine(px, py, at(ax), at(ay), at(bx), at(by))),
    );
    const amount = cover(mark - HALF_LINE);
    const tile = cover(toBox(px, py, SIZE * 0.03, SIZE * 0.03, SIZE * 0.94, SIZE * 0.94, SIZE * 0.2));
    pixels.set([...TILE.map((c, i) => Math.round(c + (BLUE[i] - c) * amount)), Math.round(255 * tile)], (y * SIZE + x) * 4);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (bytes) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc(body), body.length + 4);
  return out;
};

const header = Buffer.alloc(13);
header.writeUInt32BE(SIZE, 0);
header.writeUInt32BE(SIZE, 4);
header.set([8, 6, 0, 0, 0], 8);
const rows = Buffer.alloc((SIZE * 4 + 1) * SIZE);
for (let y = 0; y < SIZE; y++) pixels.copy(rows, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);

writeFileSync(
  new URL('../icon.png', import.meta.url),
  Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]),
);
