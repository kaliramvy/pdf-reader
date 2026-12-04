// read.js: reads a PDF with pdf.js.
// For each page: its words with position, size and style; a small drawing of the
// page WITHOUT its text (whatever is still drawn is a picture, chart, line or
// formula stroke); and sharp crops of page areas for the EPUB's pictures.

// (pdf.mjs, not pdf.min.mjs: Avast's web shield blocks the minified file in Chrome)
import * as pdfjs from './pdfjs/pdf.mjs';
import { greyPng } from './png.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const O = pdfjs.OPS;
const TEXT_OPS = new Set([O.showText, O.showSpacedText, O.nextLineShowText, O.nextLineSetSpacingShowText]);
const PAINT_OPS = new Set([O.shadingFill, O.rawFillPath, O.paintImageMaskXObject, O.paintImageMaskXObjectGroup,
  O.paintImageXObject, O.paintInlineImageXObject, O.paintInlineImageXObjectGroup, O.paintImageXObjectRepeat,
  O.paintImageMaskXObjectRepeat, O.paintSolidColorImageMask]);
// drawing without the text: every operation but the text ones
const noText = (i, list) => !TEXT_OPS.has(list.fnArray[i]);
// only the text: no images, no filled or stroked shapes (outlines that only clip are kept)
const onlyText = (i, list) => {
  const fn = list.fnArray[i];
  if (PAINT_OPS.has(fn)) return false;
  if (fn === O.constructPath) return list.argsArray[i][0] === O.endPath;
  return true;
};

export async function openPdf(bytes) {
  const lib = (p) => new URL(p, import.meta.url).href;
  return pdfjs.getDocument({
    data: bytes,
    cMapUrl: lib('./pdfjs/cmaps/'), cMapPacked: true,
    standardFontDataUrl: lib('./pdfjs/standard_fonts/'),
    wasmUrl: lib('./pdfjs/wasm/'),
    fontExtraProperties: true,   // keeps each font's name: bold / italic / code / maths fonts
  }).promise;
}

// The words of a page, in points from the page's top-left corner.
// Each item: {s, x0, x1, base, top, bot, size, font, mono, rot}
export async function readText(page) {
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const items = [];
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue;
    const m = pdfjs.Util.transform(vp.transform, it.transform);
    const size = Math.hypot(m[2], m[3]);
    if (size < 2) continue;
    const st = tc.styles[it.fontName] || {};
    const asc = st.ascent > 0.3 ? Math.min(st.ascent, 1) : 0.8;
    const desc = st.descent < 0 ? Math.max(st.descent, -0.4) : -0.2;
    const rot = !(m[0] > 0 && Math.abs(m[1]) < 0.05 * m[0]);  // not left-to-right horizontal
    const base = m[5];
    // the box from its four corners (also right for turned text, e.g. a chart's side labels)
    const len = Math.hypot(m[0], m[1]) || 1, w = Math.max(it.width, 0.1);
    const ux = (m[0] / len) * w, uy = (m[1] / len) * w, vx = m[2] / size, vy = m[3] / size;
    const xs = [], ys = [];
    for (const k of [desc * size, asc * size]) for (const t of [0, 1]) { xs.push(m[4] + vx * k + ux * t); ys.push(m[5] + vy * k + uy * t); }
    items.push({
      // (¤: older fonts put the euro sign in its place and still call it ¤)
      s: it.str.replace(/¤/g, '€'), x0: rot ? Math.min(...xs) : m[4], x1: rot ? Math.max(...xs) : m[4] + w, base,
      top: Math.min(...ys), bot: Math.max(...ys), size,
      font: it.fontName, mono: st.fontFamily === 'monospace', rot,
    });
  }
  return { w: vp.width, h: vp.height, items };
}

// Draws the page twice at 1 pixel per point: without its text, and with only its text.
// ink: the textless drawing as 0 = white, 1 = light ink, 2 = dark ink (pictures, lines,
// formula strokes). textInk: 1 where text is drawn (to find symbols that have no letter
// code, which the text list misses). Also the boxes of the photos, and each font's style.
export async function readGraphics(page) {
  const vp = page.getViewport({ scale: 1 });
  const w = Math.ceil(vp.width), h = Math.ceil(vp.height);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  const task = page.render({ canvasContext: ctx, viewport: vp, recordImages: true, operationsFilter: noText });
  await task.promise;
  let px = ctx.getImageData(0, 0, w, h).data;
  const ink = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < ink.length; i += 4, j++) {
    const v = Math.min(px[i], px[i + 1], px[i + 2]);
    ink[j] = v < 200 ? 2 : v < 245 ? 1 : 0;
  }
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  // each letter's start, line and size as pdf.js draws it, by line (the text list may
  // glue an index or a power to its letter: "rt" for rₜ)
  const glyphs = new Map();
  ctx.fillText = function (s, x, y) {
    const m = this.getTransform(), px = parseFloat(/([\d.]+)px/.exec(this.font)?.[1]);
    if (px && Math.abs(m.b) + Math.abs(m.c) < 0.01 * (Math.abs(m.a) + Math.abs(m.d))) {
      const base = m.d * y + m.f, line = Math.round(base);
      if (!glyphs.has(line)) glyphs.set(line, []);
      glyphs.get(line).push({ x: m.a * x + m.e, base, size: px * Math.abs(m.d) });
    }
    return CanvasRenderingContext2D.prototype.fillText.call(this, s, x, y);
  };
  await page.render({ canvasContext: ctx, viewport: vp, operationsFilter: onlyText }).promise;
  delete ctx.fillText;
  px = ctx.getImageData(0, 0, w, h).data;
  const textInk = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < textInk.length; i += 4, j++) textInk[j] = Math.min(px[i], px[i + 1], px[i + 2]) < 160 ? 1 : 0;
  const images = [];
  const c = task.imageCoordinates;
  if (c) {
    for (let i = 0; i + 5 < c.length; i += 6) {
      const xs = [c[i], c[i + 2], c[i + 4]], ys = [c[i + 1], c[i + 3], c[i + 5]];
      const box = { x0: Math.min(...xs) * w, x1: Math.max(...xs) * w, top: Math.min(...ys) * h, bot: Math.max(...ys) * h };
      // the 4th corner: a parallelogram's bounding box needs it too
      const x3 = xs[1] + xs[2] - xs[0], y3 = ys[1] + ys[2] - ys[0];
      box.x0 = Math.max(0, Math.min(box.x0, x3 * w)); box.x1 = Math.min(w, Math.max(box.x1, x3 * w));
      box.top = Math.max(0, Math.min(box.top, y3 * h)); box.bot = Math.min(h, Math.max(box.bot, y3 * h));
      if (box.x1 - box.x0 > 2 && box.bot - box.top > 2) images.push(box);
    }
  }
  const fonts = {};
  return { w, h, ink, textInk, glyphs, images, fonts, fontOf: (name) => fontStyle(page, name, fonts) };
}

// Bold, italic, fixed-width (code) and maths fonts, from the font's flags and its
// name (TeX's names: CMBX bold, CMTI italic, CMTT typewriter, CMMI/CMSY/CMEX maths).
const BOLD = /bold|black|heavy|semibold|demi|cmbx|cmb\d|cmssbx|-b$|,b$|\bbd\b|-bd/i;
const ITALIC = /italic|oblique|cmti|cmmi|cmsl|cmssi|-it$|,i$|-i$|\bit\b/i;
const MONO = /mono|courier|consol|cmtt|typewriter|menlo|inconsolata|lucida ?console|code|sfmono|letter ?gothic/i;
const MATHFONT = /cmmi|cmsy|cmex|msbm|msam|math|symbol|mtsy|mtmi|mtex|euclid|eufm|rsfs|stmary|wasy|mt ?extra|lucidanewmath/i;

function fontStyle(page, name, cache) {
  if (!(name in cache)) {
    let f = null;
    try { if (name && page.commonObjs.has(name)) f = page.commonObjs.get(name); } catch { f = null; }
    const n = ((f && f.name) || '').replace(/^[A-Z]{6}\+/, '');
    cache[name] = {
      bold: !!(f && (f.bold || f.black)) || BOLD.test(n),
      italic: !!(f && f.italic) || ITALIC.test(n),
      mono: !!(f && f.isMonospace) || MONO.test(n),
      math: MATHFONT.test(n),
      name: n,
    };
  }
  return cache[name];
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

// Some books' bookmarks and details hold web-page codes for letters ("Black&#8211;Scholes",
// "&#963;"): the letters themselves.
export const htmlCodes = (s) => s.replace(/&(#\d+|#x[\da-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1))
    : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e.toLowerCase()]);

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
  try { await walk(outline, 1); } catch { /* a broken outline: chapters from headings */ }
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
