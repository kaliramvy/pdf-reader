// layout.js: decides what each line of a page is: running head / page number,
// heading, paragraph, list item, code, footnote, or part of a picture
// (figure, chart, table, formula), and the order to read them in.
// All sizes are in points, measured from the page's top-left corner.

const CAPTION = /^(Figure|Fig\.|FIGURE|FIG\.|Exhibit|EXHIBIT|Chart|CHART|Table|TABLE|Source|SOURCE|Plate|PLATE|Illustration|Note:)/;
const EQNUM = /^[([]\s*([A-Z]?\d+|[A-Z])(\s*[.\-–]\s*\d+)*\s*[a-z]?\s*[)\]]$/;
const BULLET = /^([•●○◦▪■□◆◇▶►▸‣⁃–—*✓✔❑❒➢➤-]|\(?\d{1,3}[.)]|\(?[a-zA-Z][.)]|\(?[ivxIVX]{1,4}[.)])$/;
const BULLET_START = /^([•●○◦▪■□◆◇▶►▸‣⁃✓✔❑❒➢➤]|\(?\d{1,2}[.)]\s|\([a-z]\)\s)/;
const MATH = /[=+−×÷±∓<>≤≥≈≠≡∼∝∞∑∏∫∮∂∇√∈∉⊂⊃⊆⊇∪∩∧∨¬∀∃→←↔⇒⇔|‖⋅⋯′″Α-Ωα-ωϐ-ϵ∀-⋿⨀-⫿\u{1D400}-\u{1D7FF}]/gu;
const GARBAGE = /[�\u0000-\u0008\u000E-\u001F-]/;
const WORDS = /[A-Za-zÀ-ɏ]{3,}/g;
const ENDS = /[.!?:]["”’)\]]*$/;

// ---------- lines ----------

// Groups words into lines. Smaller text just above/below a line inside its
// width becomes its superscripts/subscripts. A word drawn twice on top of
// itself (fake bold) is kept once and marked bold.
export function makeRows(items) {
  const list = items.filter((i) => !i.rot).sort((a, b) => a.base - b.base || a.x0 - b.x0);
  const rows = [];
  for (const it of list) {
    let row = null;
    for (let k = rows.length - 1; k >= 0 && k >= rows.length - 3; k--) {
      const r = rows[k];
      if (Math.abs(r.base - it.base) <= 0.2 * Math.min(r.size, it.size)) { row = r; break; }
    }
    if (!row) { row = { items: [], base: it.base, size: it.size }; rows.push(row); }
    const twin = row.items.find((o) => o.s === it.s && Math.abs(o.x0 - it.x0) < 0.25 * it.size);
    if (twin) { twin.fakeBold = true; continue; }
    row.items.push(it);
  }
  for (const r of rows) settle(r);
  // superscripts and subscripts
  rows.sort((a, b) => a.base - b.base);
  for (const r of rows) {
    if (r.gone) continue;
    let best = null, bestD = Infinity;
    for (const h of rows) {
      if (h === r || h.gone) continue;
      const small = r.size < h.size * 0.92 || (r.chars <= 3 && h.chars > 3 * r.chars);
      if (!small) continue;
      const d = r.base - h.base;
      if (d < -0.7 * h.size || d > 0.45 * h.size || Math.abs(d) < 0.1 * h.size) continue;
      if (r.x0 < h.x0 - 1.5 * h.size || r.x1 > h.x1 + 3 * h.size) continue;
      // a power or an index overlaps its line's height
      if (Math.min(r.bot, h.bot) - Math.max(r.top, h.top) < 0.4 * (r.bot - r.top)) continue;
      if (Math.abs(d) < bestD) { bestD = Math.abs(d); best = h; }
    }
    if (best) {
      for (const it of r.items) { it.shift = r.base < best.base ? 'sup' : 'sub'; best.items.push(it); }
      r.gone = true;
      settle(best, true);
    }
  }
  // a tiny line wedged between lines (a big Σ drawn higher than its own line, an index
  // of the line above): each of its bits joins the line whose band it sits in
  const live = rows.filter((r) => !r.gone);
  for (const r of live) {
    if (r.gone || r.chars > 4) continue;
    const moves = [];
    for (const it of r.items) {
      // the line whose height band it overlaps most
      let best = null, most = 0;
      for (const h of live) {
        if (h === r || h.gone || h.chars <= 4) continue;
        if (it.x1 < h.x0 - h.size || it.x0 > h.x1 + h.size) continue;
        const o = Math.min(it.bot, h.bot) - Math.max(it.top, h.top);
        if (o > most) { most = o; best = h; }
      }
      const inBand = most >= 0.5 * (it.bot - it.top);
      if (!best || (!inBand && Math.abs(it.base - best.base) > 0.8 * best.size)) { moves.length = 0; break; }
      moves.push([it, best]);
    }
    if (!moves.length) continue;
    for (const [it, h] of moves) {
      const d = it.base - h.base;
      // a symbol standing the whole height of the line (a ∑) is not a power or an index
      const tall = it.top <= h.base - 0.4 * h.size && it.bot >= h.base;
      if (Math.abs(d) > 0.1 * h.size && !tall) it.shift = d < 0 ? 'sup' : 'sub';
      h.items.push(it);
    }
    r.gone = true;
    for (const h of new Set(moves.map((m) => m[1]))) settle(h, true);
  }
  return rows.filter((r) => !r.gone).sort((a, b) => a.top - b.top || a.x0 - b.x0);
}

// Symbols drawn on the page but missing from the text list (their font gives no
// letter code: ε in some maths fonts, a ligature, a bullet) are added to their line
// as unknown pieces; they end up as small pictures cut from the page.
function findMissingSymbols(rows, items, gfx) {
  const ink = gfx.textInk;
  if (!ink) return;
  const W = gfx.w, H = gfx.h;
  for (const r of rows) {
    const s = r.size;
    const y0 = Math.max(0, Math.floor(r.base - 0.55 * s)), y1 = Math.min(H - 1, Math.floor(r.base - 0.05 * s));
    const xa = Math.max(0, Math.floor(r.x0 - 1.5 * s)), xb = Math.min(W - 1, Math.ceil(r.x1 + 1.5 * s));
    if (y1 <= y0 || xb <= xa) continue;
    const covered = new Uint8Array(xb - xa + 1), pad = 0.05 * s;
    for (const it of items) {
      if (it.top > y1 || it.bot < y0) continue;
      for (let x = Math.max(xa, Math.floor(it.x0 - pad)); x <= Math.min(xb, Math.ceil(it.x1 + pad)); x++) covered[x - xa] = 1;
    }
    const found = [];
    let start = -1;
    for (let x = xa; x <= xb + 1; x++) {
      let on = false;
      if (x <= xb && !covered[x - xa]) for (let y = y0; y <= y1 && !on; y++) on = ink[y * W + x] === 1;
      if (on) { if (start < 0) start = x; }
      else if (start >= 0) {
        const last = found[found.length - 1];
        if (last && start - last[1] < 0.15 * s) last[1] = x; else found.push([start, x]);
        start = -1;
      }
    }
    let added = false;
    for (const [a, b] of found) {
      // narrower than a letter and short: a slanted letter's tail (a symbol squeezed
      // between its neighbours still stands tall)
      if (b - a < 0.1 * s) continue;
      if (b - a < 0.2 * s) {
        let hi = Infinity, lo = -Infinity;
        for (let y = y0; y <= y1; y++) for (let x = a; x < b; x++) if (ink[y * W + x]) { hi = Math.min(hi, y); lo = Math.max(lo, y); break; }
        if (lo - hi < 0.3 * s) continue;
      }
      let top = Infinity, bot = -Infinity;
      for (let y = Math.max(0, Math.floor(r.base - s)); y <= Math.min(H - 1, Math.ceil(r.base + 0.35 * s)); y++) {
        for (let x = a; x < b; x++) if (ink[y * W + x]) { top = Math.min(top, y); bot = Math.max(bot, y); break; }
      }
      if (top > bot) continue;
      r.items.push({ s: '�', x0: a, x1: b, top, bot: bot + 1, base: r.base, size: s, font: null, mono: false, rot: false });
      added = true;
    }
    if (added) settle(r, true);
  }
}

// Ligatures the PDF gives no letters for (ﬁ, ﬂ, a "Th" drawn as one glyph come out as
// \u0000): the letters that make the word the book uses most often elsewhere.
// The word becomes one piece of text again; when no word fits, the glyph stays a picture.
const LIGATURES = ['fi', 'fl', 'ff', 'ffi', 'ffl', 'Th', 'ft', 'st', 'ct', 'fj', 'tt', 'Qu'];
function fixLigatures(r, words, fontOf) {
  const its = r.items;
  if (!words || !its.some((it) => it.s.includes('\u0000'))) return;
  // (the same font may come in two parts, one holding the ligatures: same name, another id)
  const sameFont = (a, b) => a.font === b.font || fontOf(a.font).name === fontOf(b.font).name;
  const glued = (a, b) => b.x0 - a.x1 < 0.25 * a.size && sameFont(a, b) && !a.shift && !b.shift &&
    !/\s$/.test(a.s) && !/^\s/.test(b.s);
  const out = [];
  for (let k = 0; k < its.length; k++) {
    let j = k;
    while (j + 1 < its.length && glued(its[j], its[j + 1])) j++;
    const run = its.slice(k, j + 1);
    const text = run.map((i) => i.s).join('');
    const fixed = text.includes('\u0000') && !fontOf(run[0].font).math ? readLigatures(text, words) : null;
    if (fixed) {
      out.push({ ...(run.find((i) => !i.s.includes('\u0000')) || run[0]), s: fixed, x0: run[0].x0,
        x1: Math.max(...run.map((i) => i.x1)), top: Math.min(...run.map((i) => i.top)), bot: Math.max(...run.map((i) => i.bot)) });
    } else out.push(...run);
    k = j;
  }
  if (out.length === its.length && out.every((it, n) => it === its[n])) return;
  r.items = out;
  settle(r, true);
}

function readLigatures(text, words) {
  let ok = true;
  const s = text.replace(/([A-Za-zÀ-ɏ]*)\u0000([A-Za-zÀ-ɏ]*)/g, (m, a, b) => {
    let best = null, most = 0;
    for (const c of LIGATURES) {
      if (c === 'Th' && a) continue;            // a capital only starts a word
      const n = words.get((a + c + b).toLowerCase()) || 0;
      if (n > most) { most = n; best = c; }
    }
    if (!best || !(a + b)) { ok = false; return m; }
    return a + best + b;
  });
  return ok ? s : null;
}

// The drawn height of a symbol: from just above its baseline down, as long as ink goes on.
function inkBox(it, gfx) {
  const ink = gfx.textInk, W = gfx.w, H = gfx.h, s = it.size, cut = 0.15 * (it.x1 - it.x0);
  if (!ink) return;
  const xa = Math.max(0, Math.ceil(it.x0 + cut)), xb = Math.min(W - 1, Math.floor(it.x1 - cut));
  if (xb < xa) return;
  const on = (y) => { for (let x = xa; x <= xb; x++) if (ink[y * W + x]) return true; return false; };
  let y = Math.max(0, Math.floor(it.base - 0.05 * s));
  const end = Math.min(H - 1, Math.ceil(it.base + 3 * s));
  while (y <= end && !on(y)) y++;
  if (y > end) return;
  const top = y;
  let empty = 0;
  while (y <= end && empty < 2) { empty = on(y) ? 0 : empty + 1; y++; }
  it.top = top; it.bot = y - empty;
}

// Recomputes a line's box, main size, text and its pieces (a big gap splits a
// line into pieces: table cells, columns, an equation number).
function settle(r, keepBase) {
  r.items.sort((a, b) => a.x0 - b.x0);
  const bySize = new Map();
  for (const it of r.items) if (!it.shift) bySize.set(Math.round(it.size * 2) / 2, (bySize.get(Math.round(it.size * 2) / 2) || 0) + it.s.length);
  let best = 0, size = r.items[0].size;
  for (const [s, n] of bySize) if (n > best) { best = n; size = s; }
  r.size = size;
  if (!keepBase) {
    const main = r.items.filter((it) => !it.shift && Math.abs(it.size - size) < 0.6);
    if (main.length) r.base = main[0].base;
  }
  // smaller text a little above or below the line: a power or an index
  for (const it of r.items) {
    const d = it.base - r.base;
    if (!it.shift && it.size < 0.88 * size && Math.abs(d) > 0.08 * size) it.shift = d < 0 ? 'sup' : 'sub';
  }
  r.x0 = Math.min(...r.items.map((i) => i.x0)); r.x1 = Math.max(...r.items.map((i) => i.x1));
  r.top = Math.min(...r.items.map((i) => i.top)); r.bot = Math.max(...r.items.map((i) => i.bot));
  r.text = joinText(r.items);
  r.chars = r.text.replace(/\s/g, '').length;
  // pieces
  r.frags = [];
  let cur = null, reach = -Infinity;
  for (const it of r.items) {
    if (!cur || it.x0 - reach > 1.3 * r.size) { cur = { items: [] }; r.frags.push(cur); reach = -Infinity; }
    cur.items.push(it); reach = Math.max(reach, it.x1);
  }
  for (const f of r.frags) { f.x0 = f.items[0].x0; f.x1 = Math.max(...f.items.map((i) => i.x1)); f.text = joinText(f.items); }
  if (r.frags.length > 1 && BULLET.test(r.frags[0].text)) {
    const [a, b] = r.frags.splice(0, 2);
    r.frags.unshift({ items: a.items.concat(b.items), x0: a.x0, x1: b.x1, text: a.text + ' ' + b.text, bullet: true });
  }
}

function joinText(items) {
  let s = '', prev = null;
  for (const it of items) {
    if (prev && it.x0 - prev.x1 > 0.12 * Math.min(it.size, prev.size) && !/\s$/.test(s) && !/^\s/.test(it.s)) s += ' ';
    s += it.s; prev = it;
  }
  return s.replace(/\s+/g, ' ').trim();
}

// ---------- running heads and page numbers (book-wide) ----------

// The text of a line with numbers blanked, to spot lines that repeat on many pages.
// (running heads sit at the same height on every page, so the height is part of the key;
// a caption under a chart lands at a different height each time)
export function edgeKey(r) {
  const t = r.text.toLowerCase().replace(/\d+/g, '#').replace(/\b[ivxlcdm]+\b/g, '#').replace(/\s+/g, ' ').trim();
  return t + '@' + Math.round(r.size) + '@' + Math.round(r.base / 4);
}

// The first two and last two lines of a page, if they are in its top or bottom part.
export function edgeRows(rows, h) {
  const top = rows.slice(0, 2).filter((r) => r.bot < h * 0.2);
  const bottom = rows.slice(-2).filter((r) => r.top > h * 0.75);
  return top.concat(bottom.filter((r) => !top.includes(r)));
}

const PAGE_NO = /^(page\s*)?(\d{1,4}|[ivxlcdm]{1,7})$/i;

// ---------- the page ----------

// gfx: from read.readGraphics. book: {body, pitch, edges (Set of edgeKey), hyphens (Set)}.
// Returns {label, blocks, scanned}; picture blocks carry a box to cut from the page.
export function layoutPage(text, gfx, book) {
  const { w, h } = text;
  const body = book.body;
  const out = { label: null, blocks: [] };
  const fontOf = gfx.fontOf;

  // A page that is one big image (a scan, a cover, a full-page plate) stays a picture.
  const pageArea = w * h;
  const big = gfx.images.find((b) => (b.x1 - b.x0) * (b.bot - b.top) > 0.7 * pageArea);
  const flat = text.items.filter((i) => !i.rot).reduce((n, i) => n + i.s.length, 0);
  const turned = text.items.filter((i) => i.rot).reduce((n, i) => n + i.s.length, 0);
  if (big || turned > Math.max(40, flat)) {
    out.blocks.push({ type: 'pic', kind: 'page', box: { x0: 0, top: 0, x1: w, bot: h }, photo: !!big });
    out.scanned = !!big;
    return out;
  }

  // TeX's big maths symbols (∑, ∫, tall brackets) and its root sign hang below their
  // baseline: their true box from the ink
  for (const it of text.items) {
    const f = fontOf(it.font);
    if (!it.rot && (/cmex|mtex|euex|txex|pxex|esint/i.test(f.name) || (f.math && it.s.trim() === '√'))) { inkBox(it, gfx); it.big = true; }
  }
  let rows = makeRows(text.items);
  for (const r of rows) fixLigatures(r, book.words, fontOf);
  findMissingSymbols(rows, text.items, gfx);
  for (const r of rows) styleRow(r, fontOf);
  // which bits of maths text shows as printed (the rest become small pictures)
  for (const r of rows) for (const it of r.items) it.textOk = textOk(it, gfx, fontOf);
  const mathPage = rows.some((r) => r.items.some((it) => it.mathFont)) || rows.reduce((n, r) => n + r.math, 0) >= 3;
  for (const r of rows) r.mathPage = mathPage;

  // running heads, page numbers: a line that repeats on many pages at the same height,
  // a lone number, or the page's first/last line ending or starting with its number
  const NUM_END = /^(\d{1,4}|[ivxlcdm]{1,7})\s+\S|\S\s+(\d{1,4}|[ivxlcdm]{1,7})$/i;
  const edgeList = edgeRows(rows, h);
  const numbers = edgeList.filter((r) => PAGE_NO.test(r.text));
  for (const r of edgeList) {
    const k = rows.indexOf(r), first = k === 0, last = k === rows.length - 1;
    const apart = first ? !rows[1] || rows[1].top - r.bot > 0.6 * r.size : last && r.top - rows[k - 1].bot > 0.6 * r.size;
    const outer = r.top < h * 0.12 || r.bot > h * 0.88;
    const small = r.size <= body * 1.15;
    // a line beside the page number (in its own size or font) is the running head, whatever its size
    const byNumber = numbers.some((n) => n !== r && r.top < n.bot && r.bot > n.top);
    if (PAGE_NO.test(r.text) || byNumber || (small && book.edges.has(edgeKey(r))) || (small && outer && apart && NUM_END.test(r.text))) {
      r.kind = 'edge';
      const m = r.text.match(/^(\d{1,4}|[ivxlcdm]{1,7})(?=\s|$)|(?:^|\s)(\d{1,4}|[ivxlcdm]{1,7})$/i);
      if (m && !(numbers.length && !numbers.includes(r))) out.label = (m[1] || m[2]);   // a lone number wins
    }
  }
  rows = rows.filter((r) => r.kind !== 'edge');

  // ---- figures, charts, photos: whatever is drawn besides the text
  const regions = inkRegions(gfx);
  rows = stackFractions(rows, regions.filter((g) => g.bot - g.top <= 4), fontOf);
  const rules = regions.filter((g) => g.bot - g.top <= 4 && g.x1 - g.x0 > 8);
  let shapes = regions.filter((g) => !(g.bot - g.top <= 4 || g.x1 - g.x0 <= 4));
  for (const b of gfx.images) shapes.push({ ...b, photo: true });
  shapes = mergeBoxes(shapes, 2);
  // notes printed left and right of a chart share their lines: such a line is cut at the chart
  const large = shapes.filter((g) => g.photo || g.bot - g.top > 2.5 * body);
  rows = rows.flatMap((r) => cutAtShapes(r, large, fontOf));

  const frame = textFrame(rows, w);
  const pics = [];
  for (const g of shapes) {
    const inside = rows.filter((r) => !r.kind && overlap(r, g) > 0.5 * area(r));
    const textChars = inside.reduce((n, r) => n + r.chars, 0);
    const wide = inside.length ? inside.reduce((n, r) => n + (r.x1 - r.x0), 0) / inside.length : 0;
    if (textChars >= 40 && inside.length >= 2 && wide > 0.6 * (g.x1 - g.x0) && !g.photo) {
      // lines drawn inside the frame too (a ruled grid): a table
      const border = (2 * (g.x1 - g.x0 + g.bot - g.top)) / 3;
      const code = inside.every((r) => r.monoShare >= 0.8);
      if (!code && g.dark > 1.6 * border) {
        for (const r of inside) r.kind = 'pic';
        pics.push({ type: 'pic', kind: 'table', box: { ...g } });
      }
      // otherwise a shaded or framed box around ordinary text or code: keep the text
      continue;
    }
    // a box of paragraphs with no drawing in it but its frame (a framed page, a sidebar):
    // the text stays text. A box with a cartoon or a chart in it stays one picture.
    if (sidebar(inside, gfx, body) && !artInside(g, gfx, body).length) {
      for (const r of inside) r.inBox = g;
      continue;
    }
    const tall = g.bot - g.top, broad = g.x1 - g.x0;
    if (tall < 2.5 * body && broad < 0.9 * (frame.right - frame.left) && !g.photo) {
      // small strokes: fraction bars, root signs, big brackets: part of a formula line
      const host = rows.find((r) => !r.kind && g.top < r.bot + 0.6 * r.size && g.bot > r.top - 0.6 * r.size && g.x0 < r.x1 + r.size && g.x1 > r.x0 - r.size);
      if (host) {
        (host.ink ||= []).push(g);
        // a symbol drawn as a shape inside the line (some books draw ε or a bullet so):
        // it becomes an unknown piece of the line, shown as a picture
        const s = host.size;
        if (g.top >= host.top - 0.3 * s && g.bot <= host.bot + 0.3 * s && g.x1 - g.x0 < 3 * s) {
          host.items.push({ s: '�', x0: g.x0, x1: g.x1, top: g.top, bot: g.bot, base: host.base, size: s, font: null, mono: false, rot: false });
          settle(host, true);
          styleRow(host, fontOf);
        }
        continue;
      }
      if (tall < 8 && broad < 8) continue;
    }
    const pic = { type: 'pic', kind: 'figure', box: { ...g }, photo: !!g.photo };
    absorb(pic, rows, frame, body);
    // turned text next to it (a chart's side labels)
    let more = true;
    while (more) {
      more = false;
      for (const it of text.items) {
        if (!it.rot || it.used) continue;
        const b = pic.box, m = 2 * it.size;
        if (it.x1 > b.x0 - m && it.x0 < b.x1 + m && it.bot > b.top - m && it.top < b.bot + m) { grow(b, it); it.used = true; more = true; }
      }
    }
    pics.push(pic);
  }
  // figures that grew into each other are one; it takes in what now lies inside or beside it
  const merged = mergePics(pics);
  for (const p of merged) if (p.kind === 'figure') absorb(p, rows, frame, body);
  pics.splice(0, pics.length, ...merged);

  // ---- tables
  findTables(rows, rules, frame, pics);

  // ---- display formulas
  findFormulas(rows, frame, body, pics);

  // ---- code, footnotes
  for (const r of rows) if (!r.kind && r.monoShare >= 0.8) r.kind = 'code';
  markNotes(rows, body, h);

  // ---- reading order: rows left, plus pictures, column by column
  const units = rows.filter((r) => !r.kind || r.kind === 'code' || r.kind === 'note');
  for (const p of mergePics(pics)) units.push({ pic: p, top: p.box.top, bot: p.box.bot, x0: p.box.x0, x1: p.box.x1 });
  const ordered = readingOrder(units, frame);

  buildBlocks(ordered, frame, book, out);
  for (const b of out.blocks) if (b.type === 'pic') pad(b.box, w, h);
  return out;
}

function styleRow(r, fontOf) {
  let chars = 0, bold = 0, ital = 0, mono = 0, math = 0, garb = 0, words = 0, scripts = 0;
  for (const it of r.items) {
    const st = fontOf(it.font);
    it.bold = st.bold || !!it.fakeBold; it.italic = st.italic;
    it.mono = it.mono || st.mono; it.mathFont = st.math;
    it.garbage = GARBAGE.test(it.s);
    const n = it.s.replace(/\s/g, '').length;
    chars += n;
    if (it.bold) bold += n;
    if (it.italic) ital += n;
    if (it.mono) mono += n;
    if (it.garbage) garb += n;
    if (it.shift) scripts += n;
    math += it.mathFont ? n : (it.s.match(MATH) || []).length;
    for (const m of it.s.match(WORDS) || []) words += m.length;
  }
  Object.assign(r, { chars, bold: bold >= 0.6 * chars, italic: ital >= 0.6 * chars,
    monoShare: chars ? mono / chars : 0, math, garb, words, scripts });
}

// A fraction inside a line of text (its numerator and denominator on little lines of
// their own above and below a bar): both join the line the bar sits in and, with the
// bar, become one small picture there.
function stackFractions(rows, bars, fontOf) {
  for (const bar of bars) {
    const over = (it) => it.x1 > bar.x0 + 1 && it.x0 < bar.x1 - 1;
    // (a one-digit numerator and denominator may already be in the line as a power and an index)
    const host = rows.find((r) => !r.gone && bar.top >= r.top - 1 && bar.bot <= r.bot + 1 &&
      bar.x0 > r.x0 - 2 * r.size && bar.x1 < r.x1 + 2 * r.size && bar.x1 - bar.x0 < 15 * r.size &&
      !r.items.some((it) => !it.shift && over(it)));
    if (!host) continue;
    const s = host.size;
    const parts = rows.filter((r) => r !== host && !r.gone && r.chars <= 30 &&
      r.x0 >= bar.x0 - 0.5 * s && r.x1 <= bar.x1 + 0.5 * s &&
      ((r.bot <= bar.top + 0.4 * s && r.bot >= bar.top - 0.8 * s) || (r.top >= bar.bot - 0.4 * s && r.top <= bar.bot + 0.8 * s)));
    const inside = host.items.filter(over);
    const stacked = inside.some((it) => it.shift === 'sup') && inside.some((it) => it.shift === 'sub');
    if (!parts.length && !stacked) continue;
    const box = { x0: bar.x0, x1: bar.x1, top: bar.top, bot: bar.bot };
    for (const it of inside) grow(box, it);
    for (const p of parts) {
      grow(box, p);
      for (const it of p.items) { it.shift = it.base < host.base ? 'sup' : 'sub'; host.items.push(it); }
      p.gone = true;
    }
    host.items.push({ s: '�', x0: box.x0, x1: box.x1, top: box.top, bot: box.bot, base: host.base, size: s, font: null, mono: false, rot: false });
    settle(host, true);
    styleRow(host, fontOf);
  }
  return rows.filter((r) => !r.gone);
}

// A line with pieces on both sides of a big drawing (or inside it and beside it)
// is cut into separate lines at the drawing's edges.
function cutAtShapes(r, shapes, fontOf) {
  if (r.frags.length < 2) return [r];
  const near = shapes.filter((g) => g.top < r.bot && g.bot > r.top);
  if (!near.length) return [r];
  const parts = [[r.frags[0]]];
  for (let k = 1; k < r.frags.length; k++) {
    const a = r.frags[k - 1].x1, b = r.frags[k].x0;
    const edge = near.some((g) => (g.x0 > a - 1 && g.x0 < b + 1) || (g.x1 > a - 1 && g.x1 < b + 1));
    if (edge) parts.push([r.frags[k]]); else parts[parts.length - 1].push(r.frags[k]);
  }
  if (parts.length === 1) return [r];
  return parts.map((fs) => {
    const s = { items: fs.flatMap((f) => f.items), base: r.base, size: r.size, mathPage: r.mathPage };
    settle(s, true); styleRow(s, fontOf);
    return s;
  });
}

// Where the page's ordinary text lines start and end.
function textFrame(rows, w) {
  const long = rows.filter((r) => r.chars >= 30);
  const use = long.length >= 3 ? long : rows;
  if (!use.length) return { left: w * 0.1, right: w * 0.9 };
  const lefts = new Map();
  for (const r of use) { const k = Math.round(r.x0); lefts.set(k, (lefts.get(k) || 0) + 1); }
  let left = use[0].x0, n = 0;
  for (const [k, c] of lefts) if (c > n || (c === n && k < left)) { n = c; left = k; }
  const rights = use.map((r) => r.x1).sort((a, b) => a - b);
  const right = rights[Math.floor(rights.length * 0.9)] ?? rights[rights.length - 1];
  return { left: Math.min(left, ...use.map((r) => r.x0).filter((x) => x > left - 3)), right: Math.max(right, left + 50) };
}

// ---------- drawn shapes ----------

// Groups the inked parts of the textless page drawing into shapes (3-point cells,
// pieces closer than about 6 points belong together).
function inkRegions(gfx) {
  const C = 3, gw = Math.ceil(gfx.w / C), gh = Math.ceil(gfx.h / C);
  const cell = new Uint8Array(gw * gh);
  for (let y = 0; y < gfx.h; y++) {
    const row = y * gfx.w, cy = ((y / C) | 0) * gw;
    for (let x = 0; x < gfx.w; x++) {
      const v = gfx.ink[row + x];
      if (v && v > cell[cy + ((x / C) | 0)]) cell[cy + ((x / C) | 0)] = v;
    }
  }
  const seen = new Uint8Array(gw * gh), out = [], stack = [];
  for (let i = 0; i < cell.length; i++) {
    if (!cell[i] || seen[i]) continue;
    let x0 = gw, x1 = 0, y0 = gh, y1 = 0, dark = 0, count = 0;
    stack.push(i); seen[i] = 1;
    while (stack.length) {
      const j = stack.pop(), cx = j % gw, cy = (j / gw) | 0;
      count++; if (cell[j] === 2) dark++;
      if (cx < x0) x0 = cx; if (cx > x1) x1 = cx; if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
      for (let dy = -2; dy <= 2; dy++) {
        const ny = cy + dy; if (ny < 0 || ny >= gh) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const nx = cx + dx; if (nx < 0 || nx >= gw) continue;
          const k = ny * gw + nx;
          if (cell[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
        }
      }
    }
    if (!dark) continue;  // only a light tint: page colour, shading
    out.push({ x0: x0 * C, x1: (x1 + 1) * C, top: y0 * C, bot: (y1 + 1) * C, dark, count });
  }
  // a thin line's box is its true thickness, not the 3-point cells
  for (const g of out) if (g.bot - g.top <= 6) g.bot = g.top + Math.min(g.bot - g.top, 3);
  return out;
}

function mergeBoxes(list, gap) {
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < list.length && !changed; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (a.x0 - gap < b.x1 && b.x0 - gap < a.x1 && a.top - gap < b.bot && b.top - gap < a.bot) {
          list[i] = { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), top: Math.min(a.top, b.top),
            bot: Math.max(a.bot, b.bot), photo: a.photo || b.photo, dark: (a.dark || 0) + (b.dark || 0) };
          list.splice(j, 1); changed = true; break;
        }
      }
    }
  }
  return list;
}

const area = (b) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.bot - b.top);
function overlap(a, b) {
  return Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.bot, b.bot) - Math.max(a.top, b.top));
}
function grow(box, r) {
  box.x0 = Math.min(box.x0, r.x0); box.x1 = Math.max(box.x1, r.x1);
  box.top = Math.min(box.top, r.top); box.bot = Math.max(box.bot, r.bot);
}

// Lines of a paragraph inside a drawn box: three or more one after another, sharing
// their left or right edge, not printed on a photo.
function sidebar(inside, gfx, body) {
  const prose = inside.filter((r) => r.size >= 0.85 * body && r.chars >= 20 && wordShare(r) >= 0.6).sort((a, b) => a.top - b.top);
  if (prose.length < 3 || prose.reduce((n, r) => n + r.chars, 0) < 120) return false;
  if (gfx.images.some((b) => prose.some((r) => overlap(r, b) > 0.5 * area(r)))) return false;
  const share = (k) => prose.filter((r) => Math.abs(r[k] - prose[0][k]) < body).length >= 0.7 * prose.length ||
    prose.filter((r) => Math.abs(r[k] - prose[prose.length - 1][k]) < body).length >= 0.7 * prose.length;
  let run = 1, best = 1;
  for (let k = 1; k < prose.length; k++) { run = prose[k].base - prose[k - 1].base < 1.6 * prose[k].size ? run + 1 : 1; best = Math.max(best, run); }
  return best >= 3 && (share('x0') || share('x1'));
}

// The drawings inside a box (a cartoon, a title drawn as a picture, a chart), without the
// box's frame: its straight lines longer than half the box are taken out first.
function artInside(g, gfx, body) {
  const x0 = Math.max(0, Math.floor(g.x0)), y0 = Math.max(0, Math.floor(g.top));
  const w = Math.min(gfx.w, Math.ceil(g.x1)) - x0, h = Math.min(gfx.h, Math.ceil(g.bot)) - y0;
  if (w <= 0 || h <= 0) return [];
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ink[y * w + x] = gfx.ink[(y0 + y) * gfx.w + x0 + x] === 2 ? 2 : 0;
  const cut = [];
  for (let y = 0; y < h; y++) for (let x = 0, s = -1; x <= w; x++) {
    const on = x < w && ink[y * w + x];
    if (on && s < 0) s = x;
    else if (!on && s >= 0) { if (x - s > 0.5 * w) for (let k = s; k < x; k++) cut.push(y * w + k); s = -1; }
  }
  for (let x = 0; x < w; x++) for (let y = 0, s = -1; y <= h; y++) {
    const on = y < h && ink[y * w + x];
    if (on && s < 0) s = y;
    else if (!on && s >= 0) { if (y - s > 0.5 * h) for (let k = s; k < y; k++) cut.push(k * w + x); s = -1; }
  }
  for (const i of cut) ink[i] = 0;
  // what is left, grouped; a scrap of the frame's rounded corners is too small to keep
  return mergeBoxes(inkRegions({ w, h, ink }), body)
    .filter((p) => p.x1 - p.x0 >= body && p.bot - p.top >= body && Math.max(p.x1 - p.x0, p.bot - p.top) >= 2 * body)
    .map((p) => ({ x0: p.x0 + x0, x1: p.x1 + x0, top: p.top + y0, bot: p.bot + y0 }));
}

// A figure takes in its labels: text inside it, and short text right beside it
// (axis numbers, legends), but never a caption or a paragraph.
function absorb(pic, rows, frame, body) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of rows) {
      if (r.kind || r.inBox) continue;   // (never a box's own text)
      const inside = overlap(r, pic.box) > 0.3 * area(r);
      // (small notes printed beside it may stand a little further off)
      const reach = (r.size < body * 0.92 ? 3 : 1.5) * r.size;
      const near = r.top < pic.box.bot + 1.2 * r.size && r.bot > pic.box.top - 1.2 * r.size &&
        r.x0 < pic.box.x1 + reach && r.x1 > pic.box.x0 - reach;
      // a label (not the short last line of a paragraph), a row of axis numbers,
      // or small notes printed beside the figure
      const short = r.chars <= 40 && r.x1 - r.x0 < 0.6 * (pic.box.x1 - pic.box.x0) && (r.x0 > frame.left + r.size || wordShare(r) < 0.5);
      const ticks = r.frags.length >= 2 && r.frags.every((f) => f.text.length <= 12) && wordShare(r) < 0.6;
      const beside = r.size < body * 0.92 && r.top < pic.box.bot && r.bot > pic.box.top;
      const label = !CAPTION.test(r.text) && (short || ticks || beside);
      if (inside && !CAPTION.test(r.text) || near && label) {
        r.kind = 'pic'; grow(pic.box, r); changed = true;
      }
    }
  }
}

// ---------- tables ----------

function findTables(rows, rules, frame, pics) {
  const colW = frame.right - frame.left;
  // a table line: two or more cells, most of them short (two columns of prose are not a table)
  // a list item or a line of code (a program's printed output) is not a table line
  const listed = (r) => r.frags[0].bullet || BULLET_START.test(r.text) || r.monoShare >= 0.8;
  const cells = (r) => !r.kind && r.frags.length >= 2 && !isEqNum(r, frame) && !listed(r) &&
    (r.frags.length >= 3 || r.frags.every((f) => f.x1 - f.x0 < 0.35 * colW));
  const free = rows.filter((r) => !r.kind);
  let i = 0;
  while (i < free.length) {
    if (!cells(free[i])) { i++; continue; }
    const group = [free[i]];
    let j = i + 1;
    while (j < free.length) {
      const r = free[j], last = group[group.length - 1];
      if (r.top - last.bot > 2.5 * r.size) break;
      // a line whose every piece starts or ends on one of the table's column edges
      const edges = group.flatMap((g) => g.frags.flatMap((f) => [f.x0, f.x1]));
      const onEdge = (x) => edges.some((e) => Math.abs(e - x) < 3);
      const aligned = r.chars <= 80 && !listed(r) && r.frags.every((f) => onEdge(f.x0) || onEdge(f.x1));
      if (cells(r) || aligned) { group.push(r); j++; } else break;
    }
    if (group.filter(cells).length >= 2) {
      const box = { x0: Infinity, x1: -Infinity, top: Infinity, bot: -Infinity };
      for (const r of group) grow(box, r);
      // the table's ruled lines, and short lines (column titles) between them
      let changed = true;
      while (changed) {
        changed = false;
        for (const l of rules) {
          if (l.used) continue;
          const wideEnough = Math.min(l.x1, box.x1) - Math.max(l.x0, box.x0) > 0.5 * (box.x1 - box.x0);
          if (wideEnough && l.top > box.top - 1.5 * group[0].size && l.bot < box.bot + 1.5 * group[0].size) {
            l.used = true; grow(box, l); changed = true;
          }
        }
        for (const r of free) {
          if (r.kind || group.includes(r) || CAPTION.test(r.text)) continue;
          const within = r.top >= box.top - 1 && r.bot <= box.bot + 1 && r.x0 < box.x1 && r.x1 > box.x0;
          // a short title over the columns, just above
          const over = r.bot <= box.top + 1 && box.top - r.bot < r.size && r.chars <= 25 && !ENDS.test(r.text) &&
            r.x0 >= box.x0 - 2 && r.x1 <= box.x1 + 2;
          if (within || over) { group.push(r); grow(box, r); changed = true; }
        }
      }
      for (const r of group) r.kind = 'pic';
      pics.push({ type: 'pic', kind: 'table', box });
    }
    i = j;
  }
}

// ---------- formulas ----------

function isEqNum(r, frame) {
  const f = r.frags[r.frags.length - 1];
  return r.frags.length >= 2 && EQNUM.test(f.text) && f.x1 > frame.right - 4 * r.size;
}

function mathy(r) { return r.math > 0 || r.garb > 0 || !!r.ink || r.scripts > 0; }
function wordShare(r) { return r.chars ? r.words / r.chars : 1; }

function findFormulas(rows, frame, body, pics) {
  const mid = (frame.left + frame.right) / 2, colW = frame.right - frame.left;
  const free = rows.filter((r) => !r.kind);
  for (const r of free) {
    if (r.monoShare >= 0.8) continue;
    const em = r.size;
    const display = r.x0 > frame.left + 1.5 * em ||
      (Math.abs((r.x0 + r.x1) / 2 - mid) < 2 * em && r.x1 - r.x0 < 0.8 * colW);
    const ws = wordShare(r);
    if (isEqNum(r, frame) ||
      (display && mathy(r) && ws < 0.5) ||
      (mathy(r) && ws < 0.2 && r.math + r.garb >= 2) ||
      (r.garb >= Math.max(3, 0.5 * r.chars))) r.formula = true;
  }
  // pieces of a formula on their own lines: numerators, limits, cases
  let changed = true;
  while (changed) {
    changed = false;
    for (let k = 0; k < free.length; k++) {
      const r = free[k];
      // (a line of words joins too if it has maths signs: "Average speed =" beside its fraction)
      if (r.formula || r.chars > 30 || (wordShare(r) >= 0.6 && !r.math) || r.monoShare >= 0.8) continue;
      const near = [free[k - 1], free[k + 1]].some((o) => o && o.formula &&
        (r.top < o.bot + 0.6 * o.size && r.bot > o.top - 0.6 * o.size) && r.x0 < o.x1 && r.x1 > o.x0);
      if (near) { r.formula = true; changed = true; }
    }
  }
  let cur = null, last = null;
  for (const r of free) {
    if (!r.formula) { cur = null; continue; }
    if (cur && r.top - last.bot < 0.9 * r.size) grow(cur.box, r);
    else { cur = { type: 'pic', kind: 'formula', box: { x0: r.x0, x1: r.x1, top: r.top, bot: r.bot } }; pics.push(cur); }
    for (const g of r.ink || []) grow(cur.box, g);
    r.kind = 'pic'; last = r;
  }
}

// ---------- footnotes ----------

const NOTE_MARK = /^(\d{1,3}|[*†‡§¶]+)(?![\d,])/;

function markNotes(rows, body, h) {
  const live = rows.filter((r) => !r.kind || r.kind === 'code');
  let k = live.length;
  while (k > 0 && live[k - 1].size < body * 0.92 && !live[k - 1].kind) k--;
  if (k === live.length) return;
  const first = live[k];
  if (first.top < h * 0.5) return;
  if (k > 0 && first.top - live[k - 1].bot < 0.8 * body) return;
  if (CAPTION.test(first.text) || (!NOTE_MARK.test(first.text) && !first.items[0].shift)) return;
  for (let i = k; i < live.length; i++) live[i].kind = 'note';
}

// ---------- reading order ----------

// One column: top to bottom. Two columns: wherever a gutter runs between them,
// the left column first, then the right; full-width items cut across both.
function readingOrder(units, frame) {
  units.sort((a, b) => a.top - b.top || a.x0 - b.x0);
  for (const u of units) u.right = frame.right;
  const left = frame.left, W = frame.right - frame.left;
  const texts = units.filter((u) => !u.pic);
  if (texts.length < 10 || W < 100) return units;
  const N = Math.ceil(W);
  const hist = new Float32Array(N + 1);
  for (const u of texts) for (const f of u.frags) {
    for (let x = Math.max(0, Math.floor(f.x0 - left)); x <= Math.min(N, Math.ceil(f.x1 - left)); x++) hist[x]++;
  }
  let gx = -1, gmin = Infinity;
  for (let x = Math.floor(0.3 * W); x <= Math.ceil(0.7 * W); x++) if (hist[x] < gmin) { gmin = hist[x]; gx = x; }
  const peak = Math.max(...hist);
  const gutter = left + gx;
  const leftOnly = texts.filter((u) => u.x1 < gutter).length, rightOnly = texts.filter((u) => u.x0 > gutter).length;
  const split = texts.filter((u) => u.frags.some((f) => f.x1 < gutter) && u.frags.some((f) => f.x0 > gutter)).length;
  if (!(gmin <= 0.05 * peak && leftOnly + split >= 5 && rightOnly + split >= 5)) return units;

  // cut rows that run across the gutter as two separate pieces into two lines
  const pieces = [];
  for (const u of units) {
    if (u.pic) { pieces.push(u); continue; }
    const L = u.frags.filter((f) => f.x1 <= gutter), R = u.frags.filter((f) => f.x0 >= gutter);
    if (L.length && R.length && L.length + R.length === u.frags.length) {
      pieces.push(subRow(u, L), subRow(u, R));
    } else pieces.push(u);
  }
  pieces.sort((a, b) => a.top - b.top || a.x0 - b.x0);
  const rightOf = (list) => { const xs = list.map((p) => p.x1).sort((a, b) => a - b); return xs[Math.floor(xs.length * 0.9)] ?? frame.right; };
  const lr = rightOf(pieces.filter((p) => !p.pic && p.x1 <= gutter + 2));
  for (const p of pieces) if (!p.pic && p.x1 <= gutter + 2) p.right = lr;
  const out = [];
  let colL = [], colR = [];
  const flush = () => { out.push(...colL, ...colR); colL = []; colR = []; };
  for (const p of pieces) {
    if (p.x1 <= gutter + 2) colL.push(p);
    else if (p.x0 >= gutter - 2) colR.push(p);
    else { flush(); out.push(p); }
  }
  flush();
  return out;
}

function subRow(r, frags) {
  const items = frags.flatMap((f) => f.items);
  const s = { ...r, items, frags };
  s.x0 = Math.min(...items.map((i) => i.x0)); s.x1 = Math.max(...items.map((i) => i.x1));
  s.top = Math.min(...items.map((i) => i.top)); s.bot = Math.max(...items.map((i) => i.bot));
  s.text = joinText(items); s.chars = s.text.replace(/\s/g, '').length;
  s.half = true;
  return s;
}

function mergePics(pics) {
  // pictures that overlap become one
  const list = pics.map((p) => ({ ...p, box: { ...p.box } }));
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      if (overlap(list[i].box, list[j].box) > 0) {
        const a = list[i], b = list[j];
        grow(a.box, b.box);
        a.kind = a.kind === 'figure' || b.kind === 'figure' ? 'figure' : a.kind === 'table' || b.kind === 'table' ? 'table' : a.kind;
        a.photo = a.photo || b.photo;
        list.splice(j, 1); changed = true; break outer;
      }
    }
  }
  return list;
}

function pad(box, w, h) {
  box.x0 = Math.max(0, box.x0 - 2); box.top = Math.max(0, box.top - 2);
  box.x1 = Math.min(w, box.x1 + 2); box.bot = Math.min(h, box.bot + 2);
}

// ---------- blocks ----------

// Turns ordered lines into headings, paragraphs, code and notes.
function buildBlocks(units, frame, book, out) {
  const body = book.body, pitch = book.pitch;
  let para = null, prev = null;
  const end = () => { para = null; };
  for (const u of units) {
    if (u.pic) { end(); out.blocks.push(u.pic); prev = null; continue; }
    const r = u;
    const gap = prev ? r.top - prev.bot : Infinity;
    const lineGap = prev ? r.base - prev.base : Infinity;

    if (r.kind === 'code') {
      const last = out.blocks[out.blocks.length - 1];
      if (last && last.type === 'code' && prev && prev.kind === 'code' && gap < 2 * r.size) last.rows.push(r);
      else { end(); out.blocks.push({ type: 'code', rows: [r], size: r.size, top: r.top }); }
      prev = r; continue;
    }
    if (r.kind === 'note') {
      const last = out.blocks[out.blocks.length - 1];
      const starts = NOTE_MARK.test(r.text) || r.items[0].shift;
      if (last && last.type === 'note' && !starts) appendRow(last, r, book);
      else { end(); out.blocks.push({ type: 'note', mark: noteMark(r), runs: [], size: r.size, top: r.top }); appendRow(out.blocks[out.blocks.length - 1], r, book); }
      prev = r; continue;
    }

    const em = r.size;
    const right = r.right ?? frame.right;
    const bigger = em >= body * 1.12;
    const standalone = gap > 0.5 * em || !prev;
    const short = r.text.split(' ').length <= 14 && r.x1 < right - 2 * em;
    // (a line starting with a bullet is a list item, however big: it stays a line of its own)
    const headingLike = r.chars > 0 && r.chars <= 160 && !BULLET_START.test(r.text) &&
      (bigger || ((r.bold || r.italic && em >= body * 1.02) && em >= body * 0.95 && standalone && short && !ENDS.test(r.text)));
    if (headingLike) {
      const last = out.blocks[out.blocks.length - 1];
      const same = last && last.type === 'h' && prev && last.key === styleKey(r) && gap < 1.0 * em;
      if (same) { appendRow(last, r, book); last.rows++; }
      else { end(); out.blocks.push({ type: 'h', key: styleKey(r), size: em, bold: r.bold, italic: r.italic, runs: [], rows: 1, top: r.top }); appendRow(out.blocks[out.blocks.length - 1], r, book); }
      prev = r; continue;
    }

    // a paragraph goes on, or a new one starts
    const bullet = BULLET_START.test(r.text) || (r.frags[0] && r.frags[0].bullet);
    let goOn = !!para && !!prev && prev.kind !== 'code' && Math.abs(para.size - em) < 0.12 * em;
    if (goOn) {
      // where this line should start if it goes on with the paragraph
      let fits;
      if (para.bodyX != null) fits = Math.abs(r.x0 - para.bodyX) < 0.7 * em;
      else if (para.textX != null) fits = Math.abs(r.x0 - para.textX) < 0.7 * em || r.x0 <= para.x0 + 0.3 * em;
      else fits = r.x0 <= para.x0 + 0.3 * em;   // under the first line, or left of an indented first line
      const ended = prev.x1 < (prev.right ?? frame.right) - 3 * em && ENDS.test(prev.text);
      // bold after plain (or plain after bold) once a sentence has ended: a question after its answer
      const restyled = r.bold !== prev.bold && ENDS.test(prev.text);
      const far = lineGap > pitch * em * 1.45 || gap > 0.9 * em;
      // (in a box the lines may wrap round a drawing: their left edge moves)
      const boxed = !!r.inBox && r.inBox === prev.inBox;
      if (bullet || (!fits && !boxed) || ended || far || restyled) goOn = false;
    }
    if (goOn && para.bodyX == null) para.bodyX = r.x0;
    if (!goOn) {
      para = { type: 'p', size: em, runs: [], top: r.top, x0: r.x0, bullet, bodyX: null,
        indent: r.x0 > frame.left + 0.7 * em && !bullet, firstRow: r };
      if (bullet && r.frags[0]) {
        const after = r.items.find((it, n) => n > 0 && it.x0 > r.items[0].x1 + 0.2 * em);
        para.textX = after ? after.x0 : null;
      }
      out.blocks.push(para);
    }
    appendRow(para, r, book);
    para.lastRow = r;
    // it may run on to the next page: its last line is full, or fills most of the column
    // without ending a sentence (a short last line ends it: "you'd have" before a formula)
    const colLeft = Math.min(para.x0, r.x0);
    para.open = r.x1 > right - 1.5 * em || (!ENDS.test(r.text) && r.x1 - colLeft > 0.7 * (right - colLeft));
    prev = r;
  }
  // a long run of big text is a paragraph in a bigger size, not a heading
  for (const b of out.blocks) {
    if (b.type === 'h' && (b.rows > 3 || b.runs.reduce((n, x) => n + (x.t || '').split(' ').length, 0) > 40)) b.type = 'p';
  }
}

function styleKey(r) { return `${Math.round(r.size * 2) / 2}|${r.bold ? 'b' : ''}|${r.italic ? 'i' : ''}`; }

function noteMark(r) {
  const m = r.text.match(/^(\d{1,3}|[*†‡§¶]+)/);
  return m ? m[1] : '';
}

// Adds a line's words to a block as styled runs; a word broken at the end of the
// previous line ("fac-" + "tors") is joined again unless the book spells it with a hyphen.
function appendRow(block, r, book) {
  const runs = block.runs;
  if (runs.length) {
    const last = runs[runs.length - 1];
    const m = last.t && last.t.match(/([A-Za-zÀ-ɏ]+)[-­‐]$/);
    const first = r.items[0] && r.items[0].s.trimStart().match(/^[a-zß-ɏ]+/);
    if (m && first && !book.hyphens.has((m[1] + '-' + first[0]).toLowerCase())) last.t = last.t.slice(0, -1);
    else if (!/[\s‐-—/-]$/.test(last.t || '')) addSpace(runs);
  }
  const items = stackScripts(fixAccents(r.items));
  const pics = mathPieces(items, r.mathPage);
  let prev = null;
  for (const it of items) {
    const piece = pics.get(it);
    if (piece && piece[0] !== it) { prev = it; continue; }   // inside a maths picture
    if (prev && it.x0 - prev.x1 > 0.12 * Math.min(it.size, prev.size) && !/\s$/.test(prev.s) && !/^\s/.test(it.s)) addSpace(runs);
    if (piece) {
      // at least the line's own height, so letters glued to a smaller piece aren't cut
      const box = { x0: Infinity, x1: -Infinity, top: r.base - 0.8 * r.size, bot: r.base + 0.25 * r.size };
      for (const p of piece) grow(box, p);
      runs.push({ img: box, size: r.size, base: r.base });
    } else {
      // (a maths font's letters are printed slanted; one sign alone is not code: a font
      // holding only that sign, a book's €, looks fixed-width to pdf.js)
      const slant = it.italic || (it.mathFont && /[A-Za-zΑ-Ωα-ω]/.test(it.s));
      const style = { b: it.bold && !(block.type === 'h' && block.bold), i: slant && !(block.type === 'h' && block.italic),
        m: it.mono && it.s.trim().length > 1, sh: it.shift || null };
      const last = runs[runs.length - 1];
      if (last && !last.img && last.b === style.b && last.i === style.i && last.m === style.m && last.sh === style.sh) last.t += it.s;
      else runs.push({ t: it.s, ...style });
    }
    prev = it;
  }
}

// ---------- maths inside a sentence ----------

const ACCENT = /[¨¯´ˆˇ˘-˝̀-ͯ]/;
const COMBINE = { '´': '́', '`': '̀', '¨': '̈', 'ˆ': '̂', '˜': '̃',
  '¯': '̄', '˘': '̆', '˙': '̇', 'ˇ': '̌', '˚': '̊' };
const MATH1 = new RegExp(MATH.source, 'u');
const TIGHT = /^[\d.,;:()[\]{}|+\-−=<>/'′*!]+$/;
const isVar = (it) => it.mathFont || (it.italic && /^\s*[A-Za-z]{1,2}\s*$/.test(it.s));

// An accent drawn as its own glyph over a letter of ordinary text ("Langren´e")
// is put on its letter (é). Over a maths letter it stays, for the picture.
function fixAccents(items) {
  const out = items.map((it) => ({ ...it }));
  for (const it of out) {
    if (!it.mathFont) it.s = it.s.replace(/([´¨ˆ˜¯˘˙ˇ˚])([A-Za-z])/g, (m, a, l) => (l + COMBINE[a]).normalize('NFC'));
  }
  // an accent ending a piece goes on the letter starting the next, inside the word
  // ("It ˆ" "o’s lemma": Itô’s lemma)
  for (let k = 0; k + 1 < out.length; k++) {
    const a = out[k], b = out[k + 1], m = a.s.match(/[A-Za-z]\s?([´¨ˆ˜¯˘˙ˇ˚])$/);
    if (!m || a.mathFont || b.mathFont || b.shift || !/^[A-Za-z]/.test(b.s)) continue;
    a.s = a.s.slice(0, m.index + 1);
    b.s = (b.s[0] + COMBINE[m[1]]).normalize('NFC') + b.s.slice(1);
  }
  for (let k = 0; k < out.length; k++) {
    const a = out[k];
    if (!/^\s*[´¨ˆ˜¯˘˙ˇ˚]\s*$/.test(a.s)) continue;
    const mid = (a.x0 + a.x1) / 2;
    const host = out.find((o) => o !== a && !o.gone && mid >= o.x0 && mid <= o.x1 && /[A-Za-z]/.test(o.s));
    if (!host || isVar(host) || host.shift) continue;
    const i = Math.min(host.s.length - 1, Math.max(0, Math.floor(((mid - host.x0) / (host.x1 - host.x0)) * host.s.length)));
    host.s = (host.s.slice(0, i + 1) + COMBINE[a.s.trim()] + host.s.slice(i + 1)).normalize('NFC');
    a.gone = true;
  }
  return out.filter((it) => !it.gone);
}

// A power and an index printed one above the other (a²ₜ₋ᵢ): written as text, the
// whole index comes first, then the power (aₜ₋ᵢ²).
function stackScripts(items) {
  const out = [];
  for (let k = 0; k < items.length;) {
    if (!items[k].shift) { out.push(items[k++]); continue; }
    let j = k;
    while (j < items.length && items[j].shift) j++;
    const run = items.slice(k, j);
    const stacked = run.some((a) => a.shift === 'sup' && run.some((b) => b.shift === 'sub' && a.x0 < b.x1 && b.x0 < a.x1));
    out.push(...(stacked ? run.filter((a) => a.shift === 'sub').concat(run.filter((a) => a.shift === 'sup')) : run));
    k = j;
  }
  return out;
}

// Groups of maths bits in a line: a letter with a power, an index or an accent
// (x̃ᵗₖ, E[xᵢ], σ²), a symbol with no letter code. A group that can show as printed
// (textOk: letters, digits, usual signs, their powers and indices) stays text; any
// other becomes one small picture. Footnote marks and plain text stay text.
function mathPieces(items, mathPage) {
  const isVar3 = (it) => isVar(it) || (mathPage && it.italic && /^\s*[A-Za-z]{1,3}\s*$/.test(it.s));
  const strong = (it) => it.shift || it.mathFont || it.garbage || ACCENT.test(it.s) || MATH1.test(it.s) || isVar3(it);
  const weak = (it) => it.s.trim().length <= 3 && TIGHT.test(it.s.trim());
  const groups = [];
  let cur = null, prev = null;
  for (const it of items) {
    const gap = prev ? it.x0 - prev.x1 : Infinity, em = prev ? Math.min(it.size, prev.size) : 1;
    const touching = prev && (gap < 0.2 * em && !/\s$/.test(prev.s) && !/^\s/.test(it.s) || gap < 0.35 * em && strong(it) && strong(prev));
    const can = (strong(it) || weak(it)) && (it.s.trim().length <= 6 || it.mathFont || it.shift || it.garbage);
    if (cur && touching && can) cur.push(it);
    else if (can) { cur = [it]; groups.push(cur); }
    else cur = null;
    prev = it;
  }
  const pics = new Map();
  for (const g of groups) {
    const marked = g.some((it) => ACCENT.test(it.s) || it.garbage);
    const scripts = g.some((it) => it.shift);
    const base = g.some((it) => !it.shift && (isVar3(it) || MATH1.test(it.s) || /[A-Za-z]/.test(it.s)));
    const maths = mathPage && g.some((it) => it.mathFont || isVar3(it));
    if (!(marked || (scripts && base) || maths)) continue;
    // letters, digits and signs with their own powers and indices stay text
    // (a reader can then fit the line to the page and colour it)
    if (!marked && g.every((it) => it.textOk) && !twoLevels(g)) continue;
    for (const it of g) pics.set(it, g);
  }
  return pics;
}

// A power of a power (eˣ²): only the picture shows it.
const twoLevels = (g) => g.some((a) => a.shift && g.some((b) => b.shift === a.shift && Math.abs(a.base - b.base) > 0.25 * Math.max(a.size, b.size)));

// Maths text can show as printed: letters, digits, Greek and the usual signs.
// Not roots, sums, integrals or big brackets, not a symbol font's letters (Symbol's
// "a" is α), and not a piece with a smaller letter or one off its line: an index or a
// power the text list glued to its letter ("rt" for rₜ).
const SAFE = /^[\sA-Za-z0-9Α-Ωα-ωϐϑϕϖϰϱϵ.,;:!?'′″()[\]{}|+\-−=<>≤≥≠≈≡∼≃∝±∓×÷·⋅•∗∞∂∇∈∉⊂⊆⊃⊇∪∩→←↔⇒⇔∀∃…⋯%$£€¥/]*$/;
function textOk(it, gfx, fontOf) {
  if (it.big || it.garbage || !SAFE.test(it.s)) return false;
  if (/symbol|dingbat|wingding|zapf/i.test(fontOf(it.font).name) && /[A-Za-z]/.test(it.s)) return false;
  // (pdf.js may glue the words after an index to it, "α" "0 is a", and may put a space
  // between a maths font's letters, "QF M onth"; a maths font's ". . ." is fine)
  if (it.shift ? /\S\s+\S/.test(it.s) : it.mathFont && /[A-Za-z0-9]\s+[A-Za-z0-9]/.test(it.s)) return false;
  if (ruled(it, gfx)) return false;
  if (it.shift) return true;
  // (one letter alone hides nothing: a glued index is a second letter)
  if (it.s.trim().length < 2) return true;
  return !hidesScript(it, gfx);
}

// A line drawn just over or under it: a fraction's bar, a bar over a letter, a root's top.
function ruled(it, gfx) {
  const s = it.size, x0 = Math.max(0, Math.round(it.x0)), x1 = Math.min(gfx.w - 1, Math.round(it.x1) - 1);
  if (x1 < x0) return false;
  const covered = (y) => {
    if (y < 0 || y >= gfx.h) return false;
    let n = 0;
    for (let x = x0; x <= x1; x++) if (gfx.ink[y * gfx.w + x]) n++;
    return n >= 0.7 * (x1 - x0 + 1);
  };
  if (covered(Math.round(it.base - 0.3 * s))) return false;   // (on a shaded ground: can't tell)
  for (let k = 1; k <= Math.ceil(0.5 * s); k++) if (covered(Math.floor(it.top) - k) || covered(Math.ceil(it.bot) + k - 1)) return true;
  return false;
}

// The piece's letters as drawn: one smaller or off the line is a glued index or power.
// A piece whose letters weren't seen drawn (a font drawn as shapes) stays a picture.
function hidesScript(it, gfx) {
  const s = it.size;
  let seen = false;
  for (let y = Math.round(it.base - 0.7 * s); y <= Math.round(it.base + 0.5 * s); y++)
    for (const g of gfx.glyphs?.get(y) || []) {
      if (g.x < it.x0 - 0.5 || g.x >= it.x1 - 0.5) continue;
      if (Math.abs(g.size - s) > 0.12 * s || Math.abs(g.base - it.base) > 0.1 * s) return true;
      seen = true;
    }
  return !seen;
}

function addSpace(runs) {
  const last = runs[runs.length - 1];
  if (last && !last.img && !last.sh) { if (!/\s$/.test(last.t)) last.t += ' '; }
  else runs.push({ t: ' ' });
}
