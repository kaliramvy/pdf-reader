// book.js: the whole book. First it looks at every page's text to learn the
// book's ordinary text size, its line spacing and the lines repeated on many
// pages (running heads). Then it lays out each page, cuts its pictures, joins
// paragraphs that run on to the next page, splits chapters at the book's
// bookmarks, and writes each chapter as an XHTML page for the EPUB.

import { readText, readGraphics, renderPage, cutBox, readOutline, htmlCodes } from './read.js';
import { makeRows, edgeKey, edgeRows, layoutPage } from './layout.js';

export async function convert(doc, progress) {
  const n = doc.numPages;

  // ---- 1. every page's text: sizes, spacing, repeated lines, hyphenated words
  const sizes = new Map(), edgeCount = new Map(), hyphens = new Set(), pitches = [], words = new Map();
  for (let i = 1; i <= n; i++) {
    const page = await doc.getPage(i);
    const t = await readText(page);
    const rows = makeRows(t.items);
    for (const r of rows) {
      const k = Math.round(r.size * 2) / 2;
      sizes.set(k, (sizes.get(k) || 0) + r.chars);
      for (const m of r.text.matchAll(/[A-Za-zÀ-ɏ]+-[A-Za-zÀ-ɏ]+/g)) hyphens.add(m[0].toLowerCase());
      // the book's words, to read ligatures the PDF gives no letters for
      for (const m of r.text.matchAll(/[A-Za-zÀ-ɏ]{3,}/g)) { const k = m[0].toLowerCase(); words.set(k, (words.get(k) || 0) + 1); }
    }
    for (let k = 1; k < rows.length; k++) {
      const a = rows[k - 1], b = rows[k];
      if (Math.abs(a.size - b.size) < 0.3 && b.x0 < a.x1 && a.x0 < b.x1) {
        const p = (b.base - a.base) / a.size;
        if (p > 0.9 && p < 2.2) pitches.push(p);
      }
    }
    const seen = new Set(edgeRows(rows, t.h).map(edgeKey));
    for (const k of seen) edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    page.cleanup();
    if (i % 10 === 0 || i === n) await progress('Reading the text', i / n);
  }
  let body = 10, most = 0;
  for (const [s, c] of sizes) if (c > most) { most = c; body = s; }
  pitches.sort((a, b) => a - b);
  const pitch = pitches.length ? pitches[Math.floor(pitches.length / 2)] : 1.2;
  const edges = new Set();
  for (const [k, c] of edgeCount) if (c >= Math.max(3, n * 0.005)) edges.add(k);
  const book = { body, pitch, edges, hyphens, words };

  // ---- 2. each page: layout and pictures
  const scale = Math.min(4, Math.max(2, 36 / body));   // about 36 pixels to the text's em
  const images = [];
  const pages = [];
  let pdfLabels = null;
  try { pdfLabels = await doc.getPageLabels(); } catch { pdfLabels = null; }
  for (let i = 1; i <= n; i++) {
    const page = await doc.getPage(i);
    const t = await readText(page);
    const g = await readGraphics(page);
    const lay = layoutPage(t, g, book);
    lay.page = i;
    const cuts = [];
    for (const b of lay.blocks) {
      if (b.type === 'pic') cuts.push(b);
      for (const run of b.runs || []) if (run.img) cuts.push(run);
    }
    if (cuts.length) {
      // only the part of the page that holds pictures is drawn
      const area = { x0: Infinity, top: Infinity, x1: -Infinity, bot: -Infinity };
      for (const c of cuts) {
        const b = c.box || c.img;
        area.x0 = Math.min(area.x0, b.x0); area.top = Math.min(area.top, b.top);
        area.x1 = Math.max(area.x1, b.x1); area.bot = Math.max(area.bot, b.bot);
      }
      const shot = await renderPage(page, scale, area);
      // the page's pictures are written side by side
      const blobs = await Promise.all(cuts.map((c, k) => {
        const box = c.box || c.img;
        c.src = `img/p${i}-${k + 1}.${c.photo ? 'jpg' : 'png'}`;
        c.wEm = (box.x1 - box.x0) / body;
        return cutBox(shot, box, !!c.photo);
      }));
      blobs.forEach((blob, k) => images.push({ name: cuts[k].src, blob }));
      shot.canvas.width = shot.canvas.height = 0;
    }
    pages.push(lay);
    page.cleanup();
    await progress('Laying out the pages', i / n);
  }
  labelPages(pages, pdfLabels);

  // ---- 3. chapters
  await progress('Writing the EPUB', 1);
  const outline = (await readOutline(doc)).map((o) => ({ ...o, page: o.page + 1 }));
  const meta = await doc.getMetadata().catch(() => null);
  const info = (meta && meta.info) || {};
  return assemble(pages, outline, book, images, info);
}

// The printed page numbers: from the page's own number when found, otherwise
// counted on from its neighbours, otherwise the PDF's own labels.
function labelPages(pages, pdfLabels) {
  const shifts = new Map();
  for (const p of pages) if (p.label && /^\d+$/.test(p.label)) {
    const d = +p.label - p.page;
    shifts.set(d, (shifts.get(d) || 0) + 1);
  }
  let shift = null, best = 0;
  for (const [d, c] of shifts) if (c > best) { best = c; shift = d; }
  for (const p of pages) {
    if (p.label) continue;
    if (shift !== null && best >= 3 && p.page + shift > 0 && pages.some((q) => q.label && /^\d+$/.test(q.label) && q.page < p.page)) p.label = String(p.page + shift);
    else p.label = (pdfLabels && pdfLabels[p.page - 1]) || String(p.page);
  }
}

// ---------- putting the book together ----------

function assemble(pages, outline, book, images, info) {
  const body = book.body;

  // heading levels: the book's heading styles from biggest to smallest
  const keys = new Map();
  for (const p of pages) for (const b of p.blocks) if (b.type === 'h') keys.set(b.key, b);
  const order = [...keys.values()].sort((a, b) => b.size - a.size || (b.bold - a.bold) || (a.italic - b.italic)).map((b) => b.key);
  const levelOf = (key) => Math.min(6, order.indexOf(key) + 1);

  // one stream of blocks; a page's start is a marker; a paragraph that runs on
  // to the next page is joined, with the page marker inside it
  // (captions, pictures, notes and text in another size sit beside the running text;
  // a displayed formula is part of it: the text after it follows the formula)
  const aside = (b) => (b.type === 'pic' && b.kind !== 'formula') || b.type === 'note' ||
    (b.type === 'p' && (Math.abs(b.size / body - 1) > 0.08 || /^(Figure|Fig\.|Table|Exhibit|Chart|Source|Note)\b/i.test(plain(b.runs))));
  const flow = [];
  let open = null;   // the last paragraph, if it may go on
  for (const p of pages) {
    const marker = { type: 'page', label: p.label, page: p.page, top: 0 };
    const blocks = p.blocks.slice();
    const k = blocks.findIndex((b) => !aside(b));
    const first = blocks[k];
    if (open && first && first.type === 'p' && !first.bullet && !first.indent && Math.abs(first.size - open.size) < 0.12 * open.size) {
      joinRuns(open.runs, first.runs, book, { page: marker });
      open.open = first.open;
      blocks.splice(k, 1);
      marker.inline = true;
    }
    if (!marker.inline) flow.push(marker);
    for (const b of blocks) { b.page = p.page; flow.push(b); }
    // the page's last running text; a page of only pictures, captions or notes leaves the paragraph open
    const lastText = [...blocks].reverse().find((b) => !aside(b));
    if (lastText) open = lastText.type === 'p' && lastText.open ? lastText : null;
    else if (blocks.some((b) => b.type === 'pic' && b.kind === 'page')) open = null;
  }

  // chapters: at the bookmarks, or else at the biggest headings
  const starts = chapterStarts(flow, outline, levelOf);
  const chapters = [];
  let cur = null, si = 0;
  for (const b of flow) {
    while (si < starts.length && before(starts[si], b)) {
      const prev = cur;
      cur = { blocks: [], title: starts[si].title }; chapters.push(cur); si++;
      // the page's marker goes with the chapter that starts at the top of that page
      const m = prev && prev.blocks[prev.blocks.length - 1];
      if (m && m.type === 'page' && m.page === b.page) cur.blocks.push(prev.blocks.pop());
    }
    if (!cur) { cur = { blocks: [], title: '' }; chapters.push(cur); }
    cur.blocks.push(b);
  }
  for (let i = chapters.length - 1; i >= 0; i--) if (!chapters[i].blocks.length) chapters.splice(i, 1);
  chapters.forEach((c, i) => { c.file = `c${String(i + 1).padStart(3, '0')}.xhtml`; });

  // anchors for the table of contents
  let idn = 0;
  const where = new Map();
  for (const c of chapters) for (const b of c.blocks) where.set(b, c);
  const nav = [];
  const entries = outline.length ? outline : headingsAsOutline(flow, levelOf);
  for (const e of entries) {
    const b = e.block || flow.find((x) => before(e, x));
    if (!b || !where.get(b)) continue;
    if (b.type === 'page') { nav.push({ title: e.title || '·', level: e.level, href: `${where.get(b).file}#pg${b.page}` }); continue; }
    b.id ||= `a${++idn}`;
    nav.push({ title: e.title || '·', level: e.level, href: `${where.get(b).file}#${b.id}` });
  }
  const pageList = [];
  for (const c of chapters) for (const b of c.blocks) {
    if (b.type === 'page') pageList.push({ label: b.label, href: `${c.file}#pg${b.page}` });
    for (const r of b.runs || []) if (r.page) pageList.push({ label: r.page.label, href: `${c.file}#pg${r.page.page}` });
  }

  const indented = flow.filter((b) => b.type === 'p' && b.indent).length > flow.filter((b) => b.type === 'p').length * 0.3;
  const title = (info.Title && htmlCodes(String(info.Title)).trim()) || '';
  for (const c of chapters) c.html = chapterHtml(c, { body, levelOf, indented, title: c.title || title });
  return { chapters, nav, pageList, images, title, author: (info.Author && htmlCodes(String(info.Author)).trim()) || '', body };
}

// is a chapter start / bookmark at or before this block?
function before(s, b) {
  const page = b.page ?? 0, top = b.top ?? b.box?.top ?? 0;
  if (s.page !== page) return s.page < page;
  if (b.type === 'page') return s.y == null || s.y <= 1;
  return s.y == null || s.y <= top + 1.2 * (b.size || 12);
}

function chapterStarts(flow, outline, levelOf) {
  if (outline.length) {
    let split = 1;
    while (split < 3 && outline.filter((o) => o.level <= split).length < 3) split++;
    return outline.filter((o) => o.level <= split).map((o) => ({ page: o.page, y: o.y, title: o.title }))
      .sort((a, b) => a.page - b.page || (a.y ?? -1) - (b.y ?? -1));
  }
  const heads = flow.filter((b) => b.type === 'h');
  for (let lv = 1; lv <= 3; lv++) {
    const at = heads.filter((h) => levelOf(h.key) === lv);
    if (at.length >= 2) return at.map((h) => ({ page: h.page, y: h.top, title: plain(h.runs) }));
  }
  return [];
}

function headingsAsOutline(flow, levelOf) {
  return flow.filter((b) => b.type === 'h' && levelOf(b.key) <= 3)
    .map((b) => ({ title: plain(b.runs), level: levelOf(b.key), block: b }));
}

// Joins the rest of a paragraph from the next page; `mid` (the page marker) goes
// at the join. A word broken across the pages is joined again.
function joinRuns(runs, more, book, mid) {
  const last = runs[runs.length - 1], next = more.find((r) => r.t && r.t.trim());
  const m = last && last.t && last.t.match(/([A-Za-zÀ-ɏ]+)[-­‐]$/);
  const f = next && next.t.trimStart().match(/^[a-zß-ɏ]+/);
  if (m && f && !book.hyphens.has((m[1] + '-' + f[0]).toLowerCase())) last.t = last.t.slice(0, -1);
  else if (last && last.t && !/[\s‐-—/-]$/.test(last.t)) last.t += ' ';
  if (mid) runs.push(mid);
  runs.push(...more);
}

const plain = (runs) => (runs || []).map((r) => r.t || '').join('').replace(/\s+/g, ' ').trim();

// ---------- XHTML ----------

const esc = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const em = (x) => `${Math.round(x * 100) / 100}em`;

function chapterHtml(c, o) {
  const notes = c.blocks.filter((b) => b.type === 'note');
  const marks = new Map();   // "page|mark" -> note id
  let nn = 0;
  for (const b of notes) { b.nid = `n${b.page}-${++nn}`; if (b.mark) marks.set(`${b.page}|${b.mark}`, b.nid); }
  const out = [];
  for (const b of c.blocks) {
    if (b.type === 'note') continue;
    const id = b.id ? ` id="${b.id}"` : '';
    const rel = b.size ? b.size / o.body : 1;
    const size = Math.abs(rel - 1) > 0.06 ? `font-size:${em(rel)};` : '';
    if (b.type === 'page') out.push(`<span epub:type="pagebreak" role="doc-pagebreak" id="pg${b.page}" title="${esc(b.label)}"></span>`);
    else if (b.type === 'h') {
      const lv = o.levelOf(b.key);
      const style = `font-size:${em(rel)};font-weight:${b.bold ? 'bold' : 'normal'};font-style:${b.italic ? 'italic' : 'normal'}`;
      out.push(`<h${lv}${id} style="${style}">${runsHtml(b.runs, b.page, marks, o)}</h${lv}>`);
    } else if (b.type === 'p') {
      const cls = [b.bullet ? 'li' : '', b.indent || !o.indented ? '' : 'ni'].filter(Boolean).join(' ');
      let html = runsHtml(b.runs, b.page, marks, o);
      // (the gap after a list's mark stays as wide in every item: justifying stretches
      // ordinary spaces only, not an en space)
      if (b.bullet) html = html.replace(/^((?:<[^>]+>)*(?:[^\s<]{1,4}|<img[^>]*>))\s+/, '$1 ');
      out.push(`<p${id}${cls ? ` class="${cls}"` : ''}${size ? ` style="${size}"` : ''}>${html}</p>`);
    } else if (b.type === 'code') {
      out.push(`<pre${id}${size ? ` style="${size}"` : ''}>${esc(codeText(b.rows))}</pre>`);
    } else if (b.type === 'pic') {
      const w = b.kind === 'page' ? 'width:100%' : `width:${em(b.wEm)}`;
      out.push(`<div${id} class="pic ${b.kind}"><img src="${b.src}" alt="${b.kind}" style="${w}"/></div>`);
    }
  }
  if (notes.length) {
    out.push('<section class="notes" epub:type="footnotes"><hr/>');
    for (const b of notes) out.push(`<aside epub:type="footnote" id="${b.nid}"><p>${runsHtml(b.runs, b.page, new Map(), o)}</p></aside>`);
    out.push('</section>');
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
<head><meta charset="UTF-8"/><title>${esc(o.title || 'Chapter')}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body${o.indented ? ' class="indented"' : ''}>
${out.join('\n')}
</body>
</html>`;
}

function runsHtml(runs, page, marks, o) {
  let s = '';
  for (const r of runs) {
    if (r.page) { s += `<span epub:type="pagebreak" role="doc-pagebreak" id="pg${r.page.page}" title="${esc(r.page.label)}"></span>`; continue; }
    if (r.img) {
      const h = (r.img.bot - r.img.top) / r.size, down = (r.img.bot - r.base) / r.size;
      s += `<img class="gi" src="${r.src}" alt="" style="height:${em(h)};vertical-align:-${em(down)}"/>`;
      continue;
    }
    let t = esc(r.t);
    if (r.sh) {
      const id = r.sh === 'sup' && marks.get(`${page}|${r.t.trim()}`);
      if (id) t = `<a epub:type="noteref" href="#${id}">${t}</a>`;
      t = `<${r.sh}>${t}</${r.sh}>`;
    }
    if (r.m) t = `<code>${t}</code>`;
    if (r.i) t = `<i>${t}</i>`;
    if (r.b) t = `<b>${t}</b>`;
    s += t;
  }
  return s.trim();
}

// Code keeps its lines and its indentation (measured in characters).
function codeText(rows) {
  const x0 = Math.min(...rows.map((r) => r.x0));
  const widths = rows.flatMap((r) => r.items.filter((i) => i.s.length > 1).map((i) => (i.x1 - i.x0) / i.s.length));
  widths.sort((a, b) => a - b);
  const cw = widths[Math.floor(widths.length / 2)] || rows[0].size * 0.6;
  return rows.map((r) => {
    let line = '';
    for (const it of r.items) {
      const col = Math.round((it.x0 - x0) / cw);
      if (col > line.length) line += ' '.repeat(col - line.length);
      else if (line && !/\s$/.test(line) && !/^\s/.test(it.s) && it.x0 - 0.3 * cw > x0 + line.length * cw) line += ' ';
      line += it.s;
    }
    return line.replace(/\s+$/, '');
  }).join('\n');
}
