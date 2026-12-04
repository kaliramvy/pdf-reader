// prep.js: one PDF page cut into the pieces the reader sets again in lines of the
// screen's width. Text lines are cut into words, each a box of the page's own picture,
// so letters, signs and formulas look exactly as printed; pictures, tables and displayed
// formulas stay whole. All of it is found from the ink: blank rows and columns split the
// page, the widest gap first, down to single lines.
// Sizes come out in points; `body` is the page's usual letter size (points to an em).

import { renderPage, cutBox } from './read.js';
import { greyPng } from './png.js';

const PX_EM = 34;   // pixels to the usual letter size: sharp at the tablet's usual text size

export async function prepPage(doc, n) {
  const page = await doc.getPage(n);
  const vp = page.getViewport({ scale: 1 });
  let body = await textSize(page);
  const S = body ? Math.min(5, Math.max(1.5, PX_EM / body)) : 3;
  const shot = await renderPage(page, S, { x0: 0, top: 0, x1: vp.width, bot: vp.height });
  const W = shot.canvas.width, H = shot.canvas.height, px = shot.px;
  const ink = new Uint8Array(W * H);
  for (let j = 0, i = 0; j < ink.length; j++, i += 4) if (px[i] * 77 + px[i + 1] * 150 + px[i + 2] * 29 < 215 * 256) ink[j] = 1;
  if (!body) body = (lineHeight(ink, W, H) || 30) / S;   // a scan: from its lines' height
  const em = body * S;

  const items = arrange(cutPage(ink, W, H, em), ink, W, em);
  const pt = (v) => Math.round((v / S) * 100) / 100;
  const out = [];
  for (const it of items) {
    if (it.t === 'pic') {
      const box = { x0: (it.x0 - 2) / S, top: (it.y0 - 2) / S, x1: (it.x1 + 2) / S, bot: (it.y1 + 2) / S };
      out.push({ t: 'pic', x0: pt(it.x0), y0: pt(it.y0), x1: pt(it.x1), y1: pt(it.y1), gap: pt(it.gap), img: await cutBox(shot, box) });
    } else {
      out.push({ t: 'p', align: it.align, ind: pt(it.ind), ml: pt(it.ml), keep: it.keep, flush: it.flush, full: it.full,
        gap: pt(it.gap), sp: pt(it.sp), y0: pt(it.lines[0].y0), y1: pt(it.lines[it.lines.length - 1].y1),
        lines: it.lines.map((l) => ({ y0: pt(l.y0), y1: pt(l.y1), b: pt(l.base), w: l.words.map(pt), ...(l.hy ? { hy: pt(l.hy) } : {}) })) });
    }
  }
  // the page's picture, for the words (only when it has words)
  let img = null;
  if (out.some((it) => it.t === 'p')) {
    img = await greyPng(px, W, 0, 0, W, H);
    if (!img) img = await new Promise((ok) => shot.canvas.toBlob(ok, 'image/png'));
  }
  page.cleanup();
  return { n, w: pt(W), h: pt(H), body, img, items: out };
}

// How many pieces at the top of a page (or its foot) stand apart from the rest: a small
// group of single lines and rules (a running head and its rule, a page number) with a gap
// of more than a line below it (above it). 0 when there is none.
export function edgeRun(items, body, foot) {
  const seq = foot ? [...items].reverse() : items;
  for (let k = 0; k < Math.min(3, seq.length - 1); k++) {
    const span = foot ? seq[0].y1 - seq[k].y0 : seq[k].y1 - seq[0].y0;
    if (span > 1.8 * body || (seq[k].t === 'p' && seq[k].lines.length > 1)) return 0;
    const gap = foot ? seq[k].y0 - seq[k + 1].y1 : seq[k + 1].y0 - seq[k].y1;
    if (gap > body) return k + 1;
  }
  return 0;
}

// The page's usual letter size (points): the size most of its letters have.
async function textSize(page) {
  const tc = await page.getTextContent();
  const count = new Map();
  for (const it of tc.items) {
    const s = Math.round(Math.hypot(it.transform[2], it.transform[3]) * 2) / 2;
    if (s >= 4 && s <= 40) count.set(s, (count.get(s) || 0) + it.str.length);
  }
  let best = 0, size = 0;
  for (const [s, k] of count) if (k > best) { best = k; size = s; }
  return size;
}

// a scanned page's usual line height: the middle height of its runs of inked rows
function lineHeight(ink, W, H) {
  const runs = [];
  let run = 0;
  for (let y = 0; y < H; y++) {
    let any = 0;
    for (let x = 0, o = y * W; x < W && !any; x++) any = ink[o + x];
    if (any) run++; else if (run) { runs.push(run); run = 0; }
  }
  runs.sort((a, b) => a - b);
  return runs[runs.length >> 1] || 0;
}

// ---------- cutting the page ----------

// Splits the page at its blank rows and columns, the widest gap first: a gap of
// columns at least 1.2 em wide (between text columns, or a picture and its text) or
// any blank rows. What can't be split is a line (or a piece of a picture). Each piece
// keeps the column it lies in (`col`), for its paragraphs.
function cutPage(ink, W, H, em) {
  const rowsOf = (r) => {
    const a = new Int32Array(r.y1 - r.y0);
    for (let y = r.y0; y < r.y1; y++) { let c = 0; for (let x = r.x0, o = y * W; x < r.x1; x++) c += ink[o + x]; a[y - r.y0] = c; }
    return a;
  };
  const colsOf = (r) => {
    const a = new Int32Array(r.x1 - r.x0);
    for (let y = r.y0; y < r.y1; y++) for (let x = r.x0, o = y * W; x < r.x1; x++) a[x - r.x0] += ink[o + x];
    return a;
  };
  // blank runs at least `min` long, inside the profile: [from, to)
  const gaps = (p, min) => {
    const out = [];
    for (let i = 0; i < p.length; i++) {
      if (p[i]) continue;
      let j = i; while (j < p.length && !p[j]) j++;
      if (j - i >= min) out.push([i, j]);
      i = j;
    }
    return out;
  };
  const between = (gs, len) => {
    const out = []; let a = 0;
    for (const [g0, g1] of gs) { out.push([a, g0]); a = g1; }
    out.push([a, len]);
    return out;
  };
  const prose = (list) => list.filter((it) => it.t === 'line' && it.x1 - it.x0 >= 10 * em).length >= 2;
  const spanOf = (list) => Math.max(...list.map((i) => i.x1)) - Math.min(...list.map((i) => i.x0));
  // parts side by side whose lines sit on the same rows: a list's marks beside its text,
  // a table's columns (not text columns, nor a picture beside text)
  const aligned = (lists) => {
    if (lists.some((l) => !l.length || l.some((i) => i.t === 'pic'))) return false;
    const fewest = lists.reduce((a, b) => (b.length < a.length ? b : a));
    const others = lists.filter((l) => l !== fewest).flat();
    const hits = fewest.filter((a) => others.some((b) =>
      Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0.5 * Math.min(a.y1 - a.y0, b.y1 - b.y0))).length;
    return hits >= 0.7 * fewest.length;
  };
  // a thin frame drawn round the region (a page's border, a note's box): what is inside it
  const inFrame = (r, rows, cols) => {
    const t = Math.max(2, Math.round(0.2 * em)), w = cols.length, h = rows.length;
    if (w < 4 * t || h < 4 * t) return null;
    const lineAt = (p, from, step, len) => { for (let k = 0, i = from; k < t; k++, i += step) if (p[i] >= 0.9 * len) return true; return false; };
    if (!(lineAt(rows, 0, 1, w) && lineAt(rows, h - 1, -1, w) && lineAt(cols, 0, 1, h) && lineAt(cols, w - 1, -1, h))) return null;
    return { x0: r.x0 + t, x1: r.x1 - t, y0: r.y0 + t, y1: r.y1 - t };
  };

  function cut(r, col) {
    let rows = rowsOf(r), cols = colsOf(r);
    let a = 0, b = rows.length, c = 0, d = cols.length;
    while (a < b && !rows[a]) a++;
    if (a === b) return [];
    while (!rows[b - 1]) b--;
    while (!cols[c]) c++;
    while (!cols[d - 1]) d--;
    rows = rows.subarray(a, b); cols = cols.subarray(c, d);
    r = { x0: r.x0 + c, x1: r.x0 + d, y0: r.y0 + a, y1: r.y0 + b };
    const inner = inFrame(r, rows, cols);
    if (inner) return cut(inner, col);
    const h = r.y1 - r.y0;
    // a gap of columns down the whole region (narrower in a tall one: word gaps never line up there)
    const rg = gaps(rows, 1), cg = gaps(cols, (h > 5 * em ? 0.8 : 1.2) * em);
    const widest = (gs) => gs.reduce((m, g) => Math.max(m, g[1] - g[0]), 0);
    const bigR = widest(rg), bigC = widest(cg);
    const byRows = () => between(rg.filter((g) => g[1] - g[0] >= 0.6 * bigR), rows.length)
      .flatMap(([p, q]) => cut({ x0: r.x0, x1: r.x1, y0: r.y0 + p, y1: r.y0 + q }, col));
    if (cg.length && bigC >= bigR && h > 2.2 * em) {
      const parts = between(cg.filter((g) => g[1] - g[0] >= 0.6 * bigC), cols.length)
        .map(([p, q]) => ({ x0: r.x0 + p, x1: r.x0 + q, y0: r.y0, y1: r.y1 }));
      const lists = parts.map((p) => cut(p, p));
      const textColumns = lists.every((l) => prose(l) && spanOf(l) >= 15 * em);
      if (!textColumns && rg.length && aligned(lists)) return byRows();
      // side by side: text columns stay text; a column of no running text is a picture,
      // put before the text (so the text runs on after it)
      if (lists.some(prose)) {
        return [...lists.flatMap((l, i) => (prose(l) ? [] : [picOf(l, parts[i], col)])), ...lists.filter(prose).flat()];
      }
      return [{ t: 'pic', ...r, col }];
    }
    if (rg.length) return byRows();
    // a line (it may hold wide gaps: a list's mark, a table's row, a formula and its number)
    return [{ t: h > 2.2 * em ? 'pic' : h < 0.35 * em ? 'bit' : cg.length >= 2 ? 'pic' : 'line', wide: cg.length, ...r, col }];
  }
  return cut({ x0: 0, x1: W, y0: 0, y1: H }, { x0: 0, x1: W });
}

// the box around a list of pieces, as one picture
function picOf(list, fallback, col) {
  if (!list.length) return { t: 'pic', ...fallback, col };
  return { t: 'pic', x0: Math.min(...list.map((i) => i.x0)), x1: Math.max(...list.map((i) => i.x1)),
    y0: Math.min(...list.map((i) => i.y0)), y1: Math.max(...list.map((i) => i.y1)), col };
}

// ---------- pieces into paragraphs and pictures ----------

// Within each column: lines set apart from the text's left edge (displayed formulas,
// a chart's labels) and small bits join a picture or each other when close; then the
// lines make paragraphs; then each line is cut into its words.
function arrange(pieces, ink, W, em) {
  const out = [];
  for (let i = 0; i < pieces.length;) {
    let j = i;
    while (j < pieces.length && pieces[j].col === pieces[i].col) j++;
    const got = column(pieces.slice(i, j), ink, W, em);
    // a paragraph beside a picture that goes on below it, across the page
    const prev = out[out.length - 1], first = got[0];
    if (prev && prev.t === 'p' && prev.full && first && first.t === 'p' && first.flush
      && first.lines[0].y0 - prev.lines[prev.lines.length - 1].y1 < em) {
      prev.lines.push(...first.lines);
      prev.full = first.full;
      got.shift();
    }
    out.push(...got);
    i = j;
  }
  return out;
}

function column(list, ink, W, em) {
  const wide = list.filter((it) => it.t === 'line' && it.x1 - it.x0 >= 10 * em);
  const ref = wide.length ? wide : list;
  // the text's left and right edges: where most of its lines start and end
  const edge = (vals, low) => {
    vals.sort((a, b) => a - b);
    let best = vals[0], most = 0;
    for (let i = 0, j = 0; i < vals.length; i++) {
      while (j < vals.length && vals[j] - vals[i] <= 0.5 * em) j++;
      if (j - i > most || (!low && j - i === most)) { most = j - i; best = low ? vals[i] : vals[j - 1]; }
    }
    return best;
  };
  const left = edge(ref.map((it) => it.x0), true), right = edge(ref.map((it) => it.x1), false);
  const apart = (it) => it.t !== 'line' || (it.x0 > left + 2 * em && it.x1 < right - 0.5 * em);

  // clusters of pictures, bits and set-apart lines that lie close together
  const items = [];
  // (a line of a picture's own: very close to it and within its width, e.g. a screen's top row)
  const within = (a, b) => a.x0 >= b.x0 - 0.5 * em && a.x1 <= b.x1 + 0.5 * em;
  for (const it of list) {
    const prev = items[items.length - 1];
    const gap = prev ? it.y0 - prev.y1 : Infinity;
    const own = prev && gap < 0.6 * em && ((it.t === 'pic' && prev.t === 'line' && within(prev, it)) || (prev.t === 'pic' && it.t === 'line' && within(it, prev)));
    if (prev && (own || (apart(it) && prev.apart && gap < (it.t === 'pic' || prev.t === 'pic' ? 0.8 : 0.5) * em))) {
      prev.x0 = Math.min(prev.x0, it.x0); prev.x1 = Math.max(prev.x1, it.x1); prev.y1 = Math.max(prev.y1, it.y1);
      prev.n++;
      if (it.t === 'pic' || own) { prev.t = 'pic'; prev.apart = true; }
      continue;
    }
    items.push({ ...it, apart: apart(it), n: 1 });
  }
  for (const it of items) {
    if (it.t === 'bit' || it.n > 1 || it.y1 - it.y0 > 2.2 * em || (it.wide && it.apart)) it.t = 'pic';
  }

  // the usual space between two lines of a paragraph
  const lineGaps = [];
  for (let k = 1; k < items.length; k++) {
    const g = items[k].y0 - items[k - 1].y1;
    if (items[k].t === 'line' && items[k - 1].t === 'line' && g < em) lineGaps.push(g);
  }
  lineGaps.sort((a, b) => a - b);
  const lead = lineGaps.length ? lineGaps[lineGaps.length >> 1] : 0.3 * em;

  const out = [];
  let para = null, prevBottom = null;
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    const gap = prevBottom == null ? 0 : Math.max(0, it.y0 - prevBottom - lead);
    prevBottom = it.y1;
    if (it.t === 'pic') { para = null; out.push({ t: 'pic', x0: it.x0, x1: it.x1, y0: it.y0, y1: it.y1, gap }); continue; }
    const last = para && para.lines[para.lines.length - 1];
    const next = items[k + 1] && items[k + 1].t === 'line' ? items[k + 1] : null;
    const line = { ...it, ...words(it, ink, W, em) };
    // (a numbered or bulleted item's next line starts under its second word)
    const hanging = last && last.words.length >= 4 && Math.abs(last.words[2] - it.x0) < 0.3 * em;
    const starts = !para
      || gap > 0.45 * em                                               // space above
      || right - last.x1 > line.words[1] - line.words[0] + 0.4 * em    // this line's first word would have fitted on the line before
      || (it.x0 < last.x0 - 0.6 * em && para.lines.length > 1)         // starts further left (not after an indented first line)
      // a first line's indent (after a paragraph of one indented line too)
      || (it.x0 > (para.lines.length === 1 ? left : last.x0) + 0.6 * em && !hanging && (!next || next.x0 < it.x0 - 0.6 * em));
    if (starts) { para = { t: 'p', lines: [line], gap }; out.push(para); } else para.lines.push(line);
  }
  for (const p of out) {
    if (p.t !== 'p') continue;
    const first = p.lines[0], rest = p.lines.slice(1), lastLine = p.lines[p.lines.length - 1];
    p.ml = rest.length ? Math.max(0, Math.min(...rest.map((l) => l.x0)) - left) : 0;
    p.ml += Math.max(0, left - first.x0);   // (a number hanging out in the margin comes in)
    p.ind = Math.max(first.x0, left) - left - p.ml;
    p.flush = first.x0 < left + 0.6 * em;                                  // may go on from the page before
    p.full = lastLine.x1 > right - 2 * em;                                 // may go on to the next page
    const width = first.x1 - first.x0, mid = (first.x0 + first.x1) / 2 - (left + right) / 2;
    p.align = rest.length || p.full ? 'j' : width < 0.8 * (right - left) && first.x0 > left + em && Math.abs(mid) < 1.5 * em ? 'c' : 'l';
    if (p.align === 'c') { p.ml = 0; p.ind = 0; }
    p.keep = !rest.length && !p.full;                                      // a heading (a short line alone): stays with what follows
    const gaps = p.lines.flatMap((l) => l.gaps).sort((a, b) => a - b);
    p.sp = gaps.length ? gaps[gaps.length >> 1] : 0.3 * em;                // the usual space between its words
  }
  return out;
}

// A line's words (left and right of each, pixels) and its baseline.
function words(it, ink, W, em) {
  const cols = new Int32Array(it.x1 - it.x0), rows = new Int32Array(it.y1 - it.y0);
  for (let y = it.y0; y < it.y1; y++) {
    for (let x = it.x0, o = y * W; x < it.x1; x++) if (ink[o + x]) { cols[x - it.x0]++; rows[y - it.y0]++; }
  }
  // a gap between words: where the line's own gaps jump from letter gaps to word gaps,
  // or else a fifth of its letter size (a title's letters stand further apart)
  const size = Math.max(em, 0.7 * (it.y1 - it.y0));
  const blanks = [];
  for (let x = 0; x < cols.length; x++) {
    if (cols[x]) continue;
    let j = x; while (j < cols.length && !cols[j]) j++;
    blanks.push(j - x); x = j;
  }
  const sizes = [...new Set(blanks)].filter((s) => s < 1.2 * em).sort((a, b) => a - b);
  let gap = 0.2 * size;
  for (let i = 1; i < sizes.length; i++) {
    if (sizes[i] >= 0.12 * size && sizes[i] >= 1.5 * sizes[i - 1]) { gap = Math.min(Math.sqrt(sizes[i] * sizes[i - 1]), 0.3 * size); break; }
  }
  const out = [], gaps = [];
  let start = 0, blank = 0;
  for (let x = 0; x < cols.length; x++) {
    if (cols[x]) {
      if (blank >= gap && x - blank > start) { out.push(it.x0 + start, it.x0 + x - blank); gaps.push(blank); start = x; }
      blank = 0;
    } else blank++;
  }
  out.push(it.x0 + start, it.x1);
  // the baseline: below the last row that still has a good part of the line's ink
  let most = 0;
  for (const r of rows) most = Math.max(most, r);
  let b = rows.length;
  while (b > 1 && rows[b - 1] < 0.35 * most) b--;
  // a hyphen ending the line (a word broken across two lines): the line ends in a short
  // dash halfway up the letters, part of the last word; hy: where the word ends without it
  let hy;
  const inkRows = (x) => {
    let t = Infinity, u = -1;
    for (let y = it.y0, o = it.x0 + x; y < it.y1; y++) if (ink[y * W + o]) { t = Math.min(t, y); u = Math.max(u, y); }
    return [t, u];
  };
  const [top, bot] = inkRows(cols.length - 1), mid = (top + bot) / 2, baseY = it.y0 + b;
  if (bot - top + 1 <= 0.2 * em && mid < baseY - 0.12 * em && mid > baseY - 0.5 * em) {
    let s = cols.length - 1;   // back along the dash, while the ink stays in its band
    while (s > 0) { const [t, u] = inkRows(s - 1); if (u < 0 || t < top - 1 || u > bot + 1) break; s--; }
    const dash = cols.length - s;
    let p = s - 1;
    while (p > 0 && !cols[p]) p--;
    if (dash >= 0.12 * em && dash <= 0.45 * em && it.x0 + p + 1 > out[out.length - 2]) hy = it.x0 + p + 1;
  }
  return { words: out, gaps, base: it.y0 + b, hy };
}
