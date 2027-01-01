// Reads one chunk's buildings; tools/bake.py, pack() writes them.
export function unpack(raw, size, blocks) {
  const head = new Uint32Array(raw.buffer.slice(0, 4 * (1 + blocks * blocks)));
  const n = head.reduce((a, b) => a + b, 0), o = head.byteLength;
  if (raw.length !== o + n * 8) throw new Error('bad building file');
  const place = (k) => Float32Array.from(new Uint16Array(raw.buffer.slice(o + k * 2 * n, o + (k + 1) * 2 * n)), (v) => v / 65535 * size);
  const metres = (k) => Float32Array.from(raw.subarray(o + k * n, o + (k + 1) * n), (v) => (v / 14) ** 2);
  return { count: n, large: head[0], counts: head.subarray(1), x: place(0), z: place(1), w: metres(4), d: metres(5), h: metres(6),
    a: Float32Array.from(raw.subarray(o + 7 * n, o + 8 * n), (v) => v / 256 * Math.PI) };
}
