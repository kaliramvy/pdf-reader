// app.js: the screen. Pick a PDF, press Convert, the EPUB is saved (to Downloads).

import { openPdf } from './read.js';
import { convert } from './book.js';
import { makeEpub } from './epub.js';

const $ = (id) => document.getElementById(id);

// let the screen update between pages without timers (timers slow down in the background)
const breathe = () => new Promise((ok) => { const c = new MessageChannel(); c.port1.onmessage = ok; c.port2.postMessage(0); });

function status(text, frac) {
  $('status').textContent = text;
  $('bar').style.visibility = frac == null ? 'hidden' : 'visible';
  if (frac != null) $('bar').firstElementChild.style.width = `${Math.round(frac * 100)}%`;
}

$('file').addEventListener('change', () => { $('go').disabled = !$('file').files[0]; status(''); });

$('go').addEventListener('click', async () => {
  const file = $('file').files[0];
  if (!file) return;
  const name = file.name.replace(/\.pdf$/i, '');
  $('go').disabled = true;
  let lock = null, doc = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { lock = null; }
  try {
    status('Opening…', 0);
    doc = await openPdf(new Uint8Array(await file.arrayBuffer()));
    let shown = 0, stage = '';
    const book = await convert(doc, async (what, frac) => {
      if (what !== stage || frac - shown >= 0.005 || frac === 1) { status(`${what}…`, frac); shown = frac; stage = what; }
      await breathe();
    });
    if (!book.title) book.title = name;
    const epub = await makeEpub(book, await cover(doc));
    save(epub, `${name}.epub`);
    status(`Saved ${name}.epub`);
  } catch (e) {
    console.error(e);
    status(`Could not convert this PDF: ${e.message || e}`);
  } finally {
    lock?.release?.();
    doc?.loadingTask?.destroy();
    $('go').disabled = false;
  }
});

// the first page, as the book's cover picture
async function cover(doc) {
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: Math.min(3, 900 / page.getViewport({ scale: 1 }).width) });
  const c = document.createElement('canvas');
  c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
}

function save(blob, fileName) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
