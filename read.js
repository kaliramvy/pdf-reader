// read.js: reads a PDF with pdf.js: opens it, draws a page (or a part of it) sharp,
// cuts boxes out of a drawn page, and reads the book's bookmarks.

// (pdf.mjs, not pdf.min.mjs: Avast's web shield blocks the minified file in Chrome)
import * as pdfjs from './pdfjs/pdf.mjs';
import { greyPng } from './png.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdfjs/pdf.worker.min.mjs', import.meta.url).href;

export async function openPdf(bytes) {
  const lib = (p) => new URL(p, import.meta.url).href;
  return pdfjs.getDocument({
    data: bytes,
    cMapUrl: lib('./pdfjs/cmaps/'), cMapPacked: true,
    standardFontDataUrl: lib('./pdfjs/standard_fonts/'),
    wasmUrl: lib('./pdfjs/wasm/'),
  }).promise;
}

// The page drawn sharp, for cutting pictures out of it (its pixels read once);
// only the part of it in `area` (points), where the pictures are.
export async function renderPage(page, scale, area) {
  const vp = page.getViewport({ scale });
  const ox = Math.max(0, Math.floor(area.x0 * scale)), oy = Math.max(0, Math.floor(area.top * scale));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.min(Math.ceil(vp.width), Math.ceil(area.x1 * scale)) - ox);
  canvas.height = Math.max(1, Math.min(Math.ceil(vp.height), Math.ceil(area.bot * scale)) - oy);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });   // drawn in memory: reading it back is quick
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -ox, -oy] }).promise;
  return { canvas, scale, ox, oy, px: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
}

// Cuts a box (in points) out of a drawn page: a grey PNG for black-and-white print,
// the browser's own PNG for colour, JPEG for photos.
export async function cutBox(shot, box, photo) {
  const { canvas, scale, ox, oy } = shot;
  const x = Math.min(canvas.width - 1, Math.max(0, Math.floor(box.x0 * scale) - ox));
  const y = Math.min(canvas.height - 1, Math.max(0, Math.floor(box.top * scale) - oy));
  const w = Math.max(1, Math.min(canvas.width, Math.ceil(box.x1 * scale) - ox) - x);
  const h = Math.max(1, Math.min(canvas.height, Math.ceil(box.bot * scale) - oy) - y);
  if (!photo) {
    const png = await greyPng(shot.px, canvas.width, x, y, w, h);
    if (png) return png;
  }
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  out.getContext('2d').drawImage(canvas, x, y, w, h, 0, 0, w, h);
  return new Promise((ok) => out.toBlob(ok, photo ? 'image/jpeg' : 'image/png', 0.85));
}

// Some books' bookmarks hold web-page codes for letters ("Black&#8211;Scholes",
// "&#963;"): the letters themselves.
export const htmlCodes = (s) => s.replace(/&(#\d+|#x[\da-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1))
    : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e.toLowerCase()]);

// The book's bookmarks with the page and height each one points to.
export async function readOutline(doc) {
  const outline = await doc.getOutline();
  const out = [];
  async function walk(list, level) {
    for (const o of list || []) {
      const at = await destination(doc, o.dest);
      if (at) out.push({ title: htmlCodes(o.title || '').trim(), level, ...at });
      await walk(o.items, level + 1);
    }
  }
  try { await walk(outline, 1); } catch { /* a broken outline: chapters every 20 pages */ }
  return out;
}

async function destination(doc, dest) {
  try {
    if (typeof dest === 'string') dest = await doc.getDestination(dest);
    if (!Array.isArray(dest)) return null;
    const ref = dest[0];
    const page = typeof ref === 'number' ? ref : await doc.getPageIndex(ref);
    let y = null;
    const kind = dest[1] && dest[1].name;
    if (kind === 'XYZ' && typeof dest[3] === 'number') y = dest[3];
    if ((kind === 'FitH' || kind === 'FitBH') && typeof dest[2] === 'number') y = dest[2];
    if (y !== null) {
      const p = await doc.getPage(page + 1);
      y = p.getViewport({ scale: 1 }).convertToViewportPoint(0, y)[1];
    }
    return { page, y };
  } catch { return null; }
}
