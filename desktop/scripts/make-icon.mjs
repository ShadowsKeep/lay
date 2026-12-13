// Draws icon.png (three linked points) without any image library. `tauri icon icon.png` makes the sizes.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const SIZE = 1024;
const pixels = Buffer.alloc(SIZE * SIZE * 4);
const points = [
  [300, 340],
  [724, 430],
  [430, 732],
];
const links = [
  [0, 1],
  [1, 2],
  [2, 0],
];

// Distance from (x, y) to the segment a-b.
function toSegment(x, y, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

// 1 inside, 0 outside, a one pixel ramp on the edge.
const cover = (distance) => Math.max(0, Math.min(1, 0.5 - distance));
const mix = (under, over, amount) => under.map((c, i) => Math.round(c + (over[i] - c) * amount));

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const corner = 200;
    const qx = Math.abs(x - SIZE / 2) - (SIZE / 2 - 32 - corner);
    const qy = Math.abs(y - SIZE / 2) - (SIZE / 2 - 32 - corner);
    const box = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - corner;
    let color = [20, 22, 27];
    color = mix(color, [111, 155, 255], cover(Math.min(...links.map(([a, b]) => toSegment(x, y, points[a], points[b]))) - 22));
    color = mix(color, [232, 234, 239], cover(Math.min(...points.map(([px, py]) => Math.hypot(x - px, y - py))) - 96));
    pixels.set([...color, Math.round(255 * cover(box))], (y * SIZE + x) * 4);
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
