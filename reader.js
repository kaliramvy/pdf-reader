// reader.js: shows a prepared book as pages the size of the screen. A chapter at a time
// is set in columns one screen wide: the browser places the words (pieces of the printed
// pages) in lines and turns the columns into pages, so text runs on from page to page;
// a heading stays with what follows it, and only a picture that doesn't fit moves on.
// Swipe, or tap either side, to turn the page; tap the middle for the bar.

import { edgeRun } from './prep.js';

const $ = (id) => document.getElementById(id);
const SIZES = [14, 15, 16, 17, 18, 19, 20, 21, 22, 24, 26, 28, 30, 33, 36];
let size = +localStorage.getItem('reader:size') || 19;

let book = null;   // { key, rec: the book's record, pagesOf(from, to), urls }
const at = { c: 0, k: 0, pages: 1, W: 0, i: 0 };   // chapter, page in it, its pages, page width, first piece shown
let pieces = [], marks = [];
let busy = false;

const css = document.createElement('style');
css.textContent = `
#flow { position: absolute; column-fill: auto; line-height: 1.45; color: #222; font-family: sans-serif; }
#flow p { margin: 0; }
#flow p.j { text-align: justify; }
#flow p.c { text-align: center; }
#flow p.k { break-after: avoid; }
#flow .w { display: inline-block; background-repeat: no-repeat; max-width: 100%; }
#flow .sp { display: inline-block; max-width: 100%; }
#flow .nw { white-space: nowrap; }
#flow div.pic { margin: 0.3em 0; text-align: center; break-inside: avoid; }
#flow div.pic img { max-width: 100%; max-height: calc(var(--h) - 0.8em); object-fit: contain; vertical-align: top; }
`;
document.head.appendChild(css);

const f = (v) => Math.round(v * 1000) / 1000;

// Reading fills the whole screen. The installed app starts so (its manifest); in a browser
// tab the first tap asks for it, once, and it stays (the browser tells how to leave it each
// time it is asked). (Only from a tap: the browser allows it then.)
export function fullScreen() {
  if (matchMedia('(display-mode: fullscreen)').matches || document.fullscreenElement) return;
  document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
}

// the width of a space in the page's font (em): word spacing adds the rest of the printed gap
const SPACE = (() => {
  const c = document.createElement('canvas').getContext('2d');
  c.font = '100px sans-serif';
  return c.measureText(' ').width / 100;
})();

// rec: the book's record (its pages' letter size, chapters, contents, page labels, the
// page header and footer heights); pagesOf(from, to): the prepared pages, in order.
export async function openBook(rec, pagesOf) {
  closeBook();
  book = { key: rec.key, rec, pagesOf, urls: [] };
  const pos = JSON.parse(localStorage.getItem('reader:pos:' + rec.key) || 'null') || { c: 0, i: 0 };
  busy = true;
  try {
    await load(Math.min(pos.c, rec.chapters.length - 1));
    show(pageOfPiece(pos.i), pos.i);
  } finally { busy = false; }
  $('flow').dataset.ready = '1';
}

export function closeBook() {
  if (!book) return;
  for (const u of book.urls) URL.revokeObjectURL(u);
  $('flow').replaceChildren();
  delete $('flow').dataset.ready;
  book = null; pieces = []; marks = [];
  $('reader').classList.remove('menu-on', 'toc-on');
}

// ---------- a chapter into the page ----------

async function load(c) {
  const b = book, rec = b.rec, E = rec.body;
  const ch = rec.chapters[c];
  const pages = await b.pagesOf(ch.from, ch.to);
  if (book !== b) return;
  for (const u of b.urls) URL.revokeObjectURL(u);
  b.urls = [];
  const url = (blob) => { const u = URL.createObjectURL(blob); b.urls.push(u); return u; };
  let styles = '', html = '', open = null;   // open: the paragraph that may go on to the next page
  // Words are written one behind: a word joins the one before it (no break there, the
  // printed gap kept) when that gap is smaller than the paragraph's usual space between
  // words, or when the one before is the first half of a word broken at a line's end.
  let held = null, joined = false, broke = false;
  const word = (span, join, sep) => {
    if (held != null) {
      if (join) { if (!joined) { html += '<span class="nw">'; joined = true; } html += held; }
      else { html += held + (joined ? '</span>' : '') + sep; joined = false; }
    }
    held = span;
  };
  const flush = () => { if (held != null) html += held + (joined ? '</span>' : ''); held = null; joined = false; broke = false; };
  const close = () => { flush(); html += '</p>'; open = null; };
  // a line's words; its last word without its hyphen when the paragraph goes on after it
  const words = (l, n, sp, goesOn) => {
    const h = l.y1 - l.y0;
    for (let k = 0; k < l.w.length; k += 2) {
      const gap = k ? l.w[k] - l.w[k - 1] : 0, join = k ? gap < 0.6 * sp : broke;
      const cut = goesOn && k === l.w.length - 2 && l.hy != null;
      const x1 = cut ? l.hy : l.w[k + 1];
      const span = `<span class="w g${n}" style="width:${f((x1 - l.w[k]) / E)}em;height:${f(h / E)}em;`
        + `vertical-align:${f((l.b - l.y1) / E)}em;background-position:${f(-l.w[k] / E)}em ${f(-l.y0 / E)}em`
        + `${join && gap ? `;margin-left:${f(gap / E)}em` : ''}"></span>`;
      // (a wide gap, after a list's mark or between a table's columns, is kept)
      word(span, join, gap > 1.2 * E ? ` <span class="sp" style="width:${f(gap / E)}em"></span> ` : ' ');
      broke = cut;
    }
  };
  for (const pg of pages) {
    if (pg.img) styles += `.g${pg.n}{background-image:url(${url(pg.img)});background-size:${f(pg.w / E)}em auto}`;
    // (the running head and foot: small, set apart, where many pages have them)
    const its = pg.items;
    const head = its.length && near(its[0].y0, rec.head) ? edgeRun(its, pg.body, false) : 0;
    const foot = its.length && near(its[its.length - 1].y1, rec.foot) ? edgeRun(its, pg.body, true) : 0;
    const items = its.slice(head, its.length - foot);
    const label = rec.labels?.[pg.n - 1] || String(pg.n);
    const mark = `<i class="pg" id="pg${pg.n}" data-l="${label.replace(/[<>&"]/g, '')}"></i>`;
    items.forEach((it, i) => {
      const goesOn = i === 0 && open && it.t === 'p' && it.flush;
      if (open && !goesOn) close();
      const m = i === 0 ? mark : '';   // (the page's mark inside its first piece of text or picture)
      // (the space above a piece, as printed; none above a page's first: it was below the running head)
      const top = `margin-top:${i === 0 ? 0 : f(Math.min(2, it.gap / E))}em`;
      if (it.t === 'pic') {
        html += `<div class="pic" style="${top}">${m}<img src="${url(it.img)}" style="width:${f((it.x1 - it.x0) / E)}em" alt=""/></div>`;
        return;
      }
      if (!goesOn) {
        // (indents no wider than a part of the screen)
        const style = `${top};margin-left:min(${f(it.ml / E)}em,30%);text-indent:${it.ind < 0 ? f(it.ind / E) + 'em' : `min(${f(it.ind / E)}em,30%)`};`
          + `word-spacing:${f(it.sp / E - SPACE)}em`;
        html += `<p class="${it.align}${it.keep ? ' k' : ''}" style="${style}">${m}`;
      } else html += m;
      const mayGoOn = i === items.length - 1 && it.full;   // to the next page
      it.lines.forEach((l, j) => words(l, pg.n, it.sp, j < it.lines.length - 1 || mayGoOn));
      open = it;
      if (!mayGoOn) close();
    });
    if (!items.length) html += mark;
  }
  if (open) close();
  $('sprites').textContent = styles;
  const flow = $('flow');
  flow.innerHTML = html;
  await Promise.all([...flow.querySelectorAll('img')].map((i) => i.decode().catch(() => {})));
  at.c = c;
  layout();
}

const near = (y, at) => at != null && Math.abs(y - at) <= 2;

function layout() {
  const page = $('page'), flow = $('flow');
  const W = page.clientWidth, H = page.clientHeight;
  const side = 10, top = 8, bottom = 8;   // (small margins)
  Object.assign(flow.style, {
    left: `${side}px`, top: `${top}px`, width: `${W - 2 * side}px`, height: `${H - top - bottom}px`,
    columnWidth: `${W - 2 * side}px`, columnGap: `${2 * side}px`, fontSize: `${size}px`,
  });
  flow.style.setProperty('--h', `${H - top - bottom}px`);
  at.W = W; at.H = H;
  pieces = [...flow.querySelectorAll('.w, .pic')];
  const last = flow.lastElementChild;
  at.pages = Math.max(1, Math.ceil((flow.scrollWidth - 2) / W), last ? pageOf(last.getBoundingClientRect().right - 1) + 1 : 1);
  marks = [...flow.querySelectorAll('i.pg')].map((m) => ({ page: pageOf(m.getBoundingClientRect().left), label: m.dataset.l }));
}

// the page (of this chapter) at a point of the screen
const pageOf = (x) => Math.floor((x - $('flow').getBoundingClientRect().left + 1) / at.W);
const pieceAt = (i) => pageOf(pieces[i].getBoundingClientRect().left + 1);

function pageOfPiece(i) {
  if (!pieces.length) return 0;
  return pieceAt(Math.max(0, Math.min(pieces.length - 1, i)));
}

// the first piece on page k
function firstPiece(k) {
  let lo = 0, hi = pieces.length - 1;
  if (hi < 0) return 0;
  while (lo < hi) { const m = (lo + hi) >> 1; if (pieceAt(m) >= k) hi = m; else lo = m + 1; }
  return lo;
}

// page k; `anchor`: the piece to keep as the place (when the same place is shown again
// after a change of text size, not a page turn)
function show(k, anchor) {
  at.k = Math.max(0, Math.min(at.pages - 1, k));
  $('flow').style.transform = `translateX(${-at.k * at.W}px)`;
  $('page').scrollLeft = 0;
  at.i = anchor ?? firstPiece(at.k);
  const m = marks.filter((x) => x.page <= at.k).pop();
  $('foot').textContent = m ? `p. ${m.label}` : '';   // (the printed page, shown in the bar)
  localStorage.setItem('reader:pos:' + book.key, JSON.stringify({ c: at.c, i: at.i, t: Date.now() }));
}

async function turn(d) {
  if (busy || !book) return;
  const k = at.k + d;
  if (k >= 0 && k < at.pages) return show(k);
  const c = at.c + d;
  if (c < 0 || c >= book.rec.chapters.length) return;
  busy = true;
  try { await load(c); show(d > 0 ? 0 : at.pages - 1); } finally { busy = false; }
}

function resize(d) {
  const i = SIZES.findIndex((s) => s >= size);
  size = SIZES[Math.max(0, Math.min(SIZES.length - 1, (i < 0 ? SIZES.length - 1 : i) + d))];
  localStorage.setItem('reader:size', size);
  const i0 = at.i;
  layout();
  show(pageOfPiece(i0), i0);
}

// ---------- the bar and the contents ----------

const ui = (cls, on) => $('reader').classList.toggle(cls, on);

function contents() {
  ui('menu-on', false);
  const rec = book.rec, list = $('toc');
  const close = document.createElement('button');
  close.textContent = '× Close'; close.className = 'close';
  close.onclick = () => ui('toc-on', false);
  const here = rec.chapters[at.c];
  const rows = (rec.outline.length ? rec.outline : rec.chapters.map((c) => ({ title: c.title, level: 1, page: c.from }))).map((t) => {
    const b = document.createElement('button');
    b.textContent = t.title || '·';
    b.style.paddingLeft = `${1 + (t.level - 1) * 1.2}em`;
    if (t.page >= here.from && t.page < here.to) b.className = 'here';
    b.onclick = () => { ui('toc-on', false); go(t.page); };
    return b;
  });
  list.replaceChildren(close, ...rows);
  ui('toc-on', true);
  list.querySelector('.here')?.scrollIntoView({ block: 'center' });
}

// to the start of a printed page
async function go(n) {
  const c = book.rec.chapters.findIndex((ch) => n >= ch.from && n < ch.to);
  if (c < 0 || busy) return;
  busy = true;
  try {
    if (c !== at.c) await load(c);
    const m = $('flow').querySelector(`#pg${n}`);
    show(m ? pageOf(m.getBoundingClientRect().left) : 0);
  } finally { busy = false; }
}

let down = null;
$('page').addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
$('page').addEventListener('pointerup', (e) => {
  if (!down || !book) return;
  const dx = e.clientX - down.x, dy = e.clientY - down.y;
  down = null;
  fullScreen();
  if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) return turn(dx < 0 ? 1 : -1);
  if (Math.hypot(dx, dy) > 12) return;
  if ($('reader').classList.contains('menu-on')) return ui('menu-on', false);
  const x = e.clientX / $('page').clientWidth;
  if (x < 0.3) turn(-1); else if (x > 0.7) turn(1); else ui('menu-on', true);
});
addEventListener('keydown', (e) => {
  if (!book || $('reader').classList.contains('toc-on') || e.target.closest?.('input')) return;   // (arrows on the slider move it, not the page)
  if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); turn(1); }
  if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); turn(-1); }
});
let timer = 0;
addEventListener('resize', () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!book || busy) return;
    // (the phone's bars coming back only cover the page's foot for a while: the pages stay as they are)
    const p = $('page');
    if (p.clientWidth === at.W && p.clientHeight <= at.H) return;
    const i0 = at.i;
    layout();
    show(pageOfPiece(i0), i0);
  }, 150);
});
$('back').onclick = () => history.back();
$('contents').onclick = () => contents();
$('smaller').onclick = () => resize(-1);
$('bigger').onclick = () => resize(1);
