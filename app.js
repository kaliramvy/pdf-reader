// app.js: the screen. Open a PDF and read it. The first time, each page is cut into
// its words and pictures (prep.js); the book is kept in the app (IndexedDB) and opens
// again where you stopped.

import { openPdf, readOutline, renderPage } from './read.js';
import { prepPage, edgeRun } from './prep.js';
import { openBook, closeBook, fullScreen } from './reader.js';

const $ = (id) => document.getElementById(id);

// let the screen update between pages without timers (timers slow down in the background)
const breathe = () => new Promise((ok) => { const c = new MessageChannel(); c.port1.onmessage = ok; c.port2.postMessage(0); });

function status(text, frac) {
  $('status').textContent = text;
  $('bar').style.display = frac == null ? 'none' : 'block';
  if (frac != null) $('bar').firstElementChild.style.width = `${Math.round(frac * 100)}%`;
}

// dark or light, everywhere (the reader shows its pages inverted)
function setTheme(dark) {
  document.body.classList.toggle('dark', dark);
  localStorage.setItem('reader:dark', dark ? '1' : '');
  document.querySelector('meta[name="theme-color"]').content = dark ? '#121212' : '#fafbfc';
  for (const b of document.querySelectorAll('.theme')) b.textContent = dark ? 'Light' : 'Dark';
  setBright(+localStorage.getItem(brightKey()) || +$('bright').min);   // (never set: the lowest)
}

// the pages' brightness, % (light: the paper; dark: the letters), kept for dark and light apart
const brightKey = () => 'reader:bright:' + (document.body.classList.contains('dark') ? 'dark' : 'light');
function setBright(v) {
  document.body.style.setProperty('--bright', v / 100);
  document.body.classList.toggle('dim', v < 100);
  $('bright').value = v;
  $('brightv').textContent = `${v} %`;
}
$('bright').oninput = () => { localStorage.setItem(brightKey(), $('bright').value); setBright(+$('bright').value); };

setTheme(!!localStorage.getItem('reader:dark'));
for (const b of document.querySelectorAll('.theme')) b.onclick = () => setTheme(!document.body.classList.contains('dark'));

// ---------- the books kept in the app ----------

const db = new Promise((ok, no) => {
  const r = indexedDB.open('pdf-reader', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('books', { keyPath: 'key' });
    r.result.createObjectStore('pages', { keyPath: ['key', 'n'] });
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function store(name, mode, f) {
  const t = (await db).transaction(name, mode), q = f(t.objectStore(name));
  return new Promise((ok, no) => { t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => no(t.error); });
}
const pagesOf = (key) => (from, to) => store('pages', 'readonly', (s) => s.getAll(IDBKeyRange.bound([key, from], [key, to - 1])));
const lastRead = (key) => JSON.parse(localStorage.getItem('reader:pos:' + key) || '{}').t || 0;

// a book's cover: its first page, drawn small when it was prepared (a book prepared
// before covers were kept: its first page's own picture, or that page's biggest picture)
async function coverOf(rec) {
  if (rec.cover) return rec.cover;
  const pg = await store('pages', 'readonly', (s) => s.get([rec.key, 1]));
  if (!pg) return null;
  if (pg.img) return pg.img;
  const area = (it) => (it.x1 - it.x0) * (it.y1 - it.y0);
  return pg.items.filter((it) => it.t === 'pic').sort((a, b) => area(b) - area(a))[0]?.img || null;
}

let coverUrls = [];
async function shelf() {
  const recs = await store('books', 'readonly', (s) => s.getAll());
  recs.sort((a, b) => lastRead(b.key) - lastRead(a.key));
  const covers = await Promise.all(recs.map(coverOf));
  for (const u of coverUrls) URL.revokeObjectURL(u);
  coverUrls = [];
  $('books').replaceChildren(...recs.map(({ key }, i) => {
    const li = document.createElement('li'), read = document.createElement('button'), drop = document.createElement('button');
    read.className = 'read';
    if (covers[i]) {
      const img = document.createElement('img');
      img.src = URL.createObjectURL(covers[i]); img.alt = '';
      coverUrls.push(img.src);
      read.append(img);
    } else {
      const blank = document.createElement('span');
      blank.className = 'blank'; blank.textContent = key;
      read.append(blank);
    }
    const name = document.createElement('span');
    name.className = 'name'; name.textContent = key;
    read.append(name);
    read.onclick = () => { fullScreen(); open(key); };
    drop.className = 'drop'; drop.textContent = '×'; drop.title = 'Remove';
    drop.onclick = async () => {
      if (!confirm(`Remove “${key}” from the app?`)) return;
      await store('books', 'readwrite', (s) => s.delete(key));
      await store('pages', 'readwrite', (s) => s.delete(IDBKeyRange.bound([key, 0], [key, Infinity])));
      localStorage.removeItem('reader:pos:' + key);
      shelf();
    };
    li.append(read, drop);
    return li;
  }));
  return recs.map((r) => r.key);
}

async function open(key) {
  const rec = await store('books', 'readonly', (s) => s.get(key));
  if (!rec) return shelf();
  history.pushState({ reading: key }, '');
  document.body.classList.add('reading');
  try { await openBook(rec, pagesOf(key)); } catch (e) {
    console.error(e);
    history.back();
    status(`Could not open this book: ${e.message || e}`);
  }
}

addEventListener('popstate', () => {
  if (!document.body.classList.contains('reading')) return;
  closeBook();
  document.body.classList.remove('reading');
  shelf();
});

// ---------- opening a PDF ----------

$('file').addEventListener('change', async () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file) return;
  const key = file.name.replace(/\.pdf$/i, '');
  if (await store('books', 'readonly', (s) => s.count(key))) return open(key);
  $('file').disabled = true;
  $('open').classList.add('busy');
  let lock = null, doc = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { lock = null; }
  try {
    status('Opening…', 0);
    doc = await openPdf(new Uint8Array(await file.arrayBuffer()));
    const cover = await firstPage(doc);
    const N = doc.numPages, sizes = [], firsts = [], lasts = [];
    for (let n = 1; n <= N; n++) {
      const pg = await prepPage(doc, n);
      await store('pages', 'readwrite', (s) => s.put({ key, ...pg }));
      if (pg.items.some((it) => it.t === 'p')) sizes.push(pg.body);
      // small pieces at the top or foot set apart from the rest: maybe a running head or foot
      if (edgeRun(pg.items, pg.body, false)) firsts.push(pg.items[0].y0);
      if (edgeRun(pg.items, pg.body, true)) lasts.push(pg.items[pg.items.length - 1].y1);
      status('Preparing the book…', n / N);
      await breathe();
    }
    sizes.sort((a, b) => a - b);
    const outline = (await readOutline(doc)).map((o) => ({ title: o.title, level: o.level, page: o.page + 1 }));
    const labels = await doc.getPageLabels().catch(() => null);
    await store('books', 'readwrite', (s) => s.put({
      key, pages: N, body: sizes[sizes.length >> 1] || 11, labels, outline, cover,
      head: repeated(firsts, N), foot: repeated(lasts, N), chapters: chapters(outline, N),
    }));
    navigator.storage?.persist?.();
    status('');
    open(key);
  } catch (e) {
    console.error(e);
    status(`Could not open this PDF: ${e.message || e}`);
    await store('pages', 'readwrite', (s) => s.delete(IDBKeyRange.bound([key, 0], [key, Infinity]))).catch(() => {});
  } finally {
    lock?.release?.();
    doc?.loadingTask?.destroy();
    $('file').disabled = false;
    $('open').classList.remove('busy');
  }
});

// the book's first page, drawn small: its cover on the books page
async function firstPage(doc) {
  const page = await doc.getPage(1);
  const shot = await renderPage(page, 360 / page.getViewport({ scale: 1 }).width, { x0: 0, top: 0, x1: 1e6, bot: 1e6 });
  return new Promise((ok) => shot.canvas.toBlob(ok, 'image/jpeg', 0.85));
}

// the height (points) where most pages have their first (or last) small piece set apart:
// a running head or page number, left out when reading
function repeated(ys, N) {
  const count = new Map();
  for (const y of ys) { const r = Math.round(y); count.set(r, (count.get(r) || 0) + 1); }
  let best = null, most = 0;
  for (const [y, k] of count) {
    const near = k + (count.get(y - 1) || 0) + (count.get(y + 1) || 0);
    if (near > most) { most = near; best = y; }
  }
  return most >= Math.max(3, 0.5 * N) ? best : null;   // (on most pages: a running head is on nearly all)
}

// chapters: from the bookmarks (the first level that has at least three), else every 20 pages
function chapters(outline, N) {
  let level = 1;
  while (level < 3 && outline.filter((o) => o.level <= level).length < 3) level++;
  const starts = [...new Set(outline.filter((o) => o.level <= level).map((o) => o.page))].filter((p) => p >= 1 && p <= N).sort((a, b) => a - b);
  if (!starts.length) for (let p = 1; p <= N; p += 20) starts.push(p);
  if (starts[0] !== 1) starts.unshift(1);
  const title = (p) => outline.find((o) => o.page === p)?.title || '';
  return starts.map((p, i) => ({ from: p, to: starts[i + 1] || N + 1, title: title(p) }));
}

// ---------- start: back to the book you were reading ----------

history.replaceState(null, '');
shelf().then((keys) => { if (keys[0] && lastRead(keys[0])) open(keys[0]); });
