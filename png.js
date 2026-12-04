// png.js: small PNG files for black-and-white print (text, formulas, line drawings):
// grey only, in 16 shades, far smaller than the browser's own colour PNGs.
// Also the checksum PNG and ZIP files both use.

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(b) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// px: RGBA pixels of the whole page drawing (width W); the box x, y, w, h in pixels.
// Returns null when the box holds real colour (it is then saved another way).
export async function greyPng(px, W, x, y, w, h) {
  const bpr = (w + 1) >> 1;                       // two pixels to a byte
  const lines = new Uint8Array(h * bpr);
  for (let j = 0; j < h; j++) {
    let i = ((y + j) * W + x) * 4, o = j * bpr;
    for (let k = 0; k < w; k++, i += 4) {
      const r = px[i], g = px[i + 1], b = px[i + 2];
      if (Math.max(r, g, b) - Math.min(r, g, b) > 40) return null;
      const v = ((r * 77 + g * 150 + b * 29) >> 8) * 15 / 255 + 0.5 | 0;
      lines[o + (k >> 1)] |= k & 1 ? v : v << 4;
    }
  }
  // each line stored as is, or as its difference from the line above (PNG's "Up"),
  // whichever is nearer to zero (the usual way to pick)
  const raw = new Uint8Array(h * (bpr + 1));
  const small = (b) => (b < 128 ? b : 256 - b);
  for (let j = 0; j < h; j++) {
    const cur = lines.subarray(j * bpr, (j + 1) * bpr), prev = j ? lines.subarray((j - 1) * bpr, j * bpr) : null;
    const o = j * (bpr + 1);
    let asIs = 0, up = 0;
    for (let k = 0; k < bpr; k++) { asIs += small(cur[k]); if (prev) up += small((cur[k] - prev[k]) & 0xFF); }
    if (prev && up < asIs) {
      raw[o] = 2;
      for (let k = 0; k < bpr; k++) raw[o + 1 + k] = (cur[k] - prev[k]) & 0xFF;
    } else raw.set(cur, o + 1);
  }
  const zdata = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const head = new Uint8Array(13), hv = new DataView(head.buffer);
  hv.setUint32(0, w); hv.setUint32(4, h); head[8] = 4; head[9] = 0;   // 4 bits, grey
  return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zdata), chunk('IEND', new Uint8Array(0))], { type: 'image/png' });
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
