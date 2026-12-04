// epub.js: packs the chapters and pictures into an EPUB 3 file (a ZIP with a
// fixed layout of files), with a table of contents and the printed page numbers.

import { crc32 } from './png.js';

const enc = new TextEncoder();
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const STYLE = `body { margin: 0 0.4em; line-height: 1.45; }
p { margin: 0.55em 0; text-indent: 0; text-align: justify; -webkit-hyphens: auto; hyphens: auto; }
body.indented p { margin: 0; text-indent: 1.3em; }
body.indented p.ni { text-indent: 0; }
p.li, body.indented p.li { margin: 0.3em 0; padding-left: 1.3em; text-indent: -1.3em; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.1em 0 0.5em; text-indent: 0; page-break-after: avoid; }
pre { font-size: 0.85em; line-height: 1.3; white-space: pre-wrap; margin: 0.7em 0; padding: 0.4em 0.5em; background: #f4f4f4; }
code { font-size: 0.92em; }
sup, sub { font-size: 0.72em; line-height: 0; }
div.pic { margin: 0.8em 0; text-align: center; text-indent: 0; }
div.pic img { max-width: 100%; height: auto; }
div.formula { margin: 0.6em 0; }
img.gi { max-width: none; }
section.notes { font-size: 0.85em; margin-top: 2em; }
section.notes p { text-indent: 0; margin: 0.4em 0; }
`;

export async function makeEpub(book, coverBlob) {
  const id = 'urn:uuid:' + crypto.randomUUID();
  const title = book.title || 'Book';
  const files = [];
  files.push({ name: 'mimetype', data: enc.encode('application/epub+zip'), store: true });
  files.push({ name: 'META-INF/container.xml', data: enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`) });

  const manifest = [], spine = [];
  manifest.push('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>');
  manifest.push('<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>');
  manifest.push('<item id="css" href="style.css" media-type="text/css"/>');
  files.push({ name: 'OEBPS/style.css', data: enc.encode(STYLE) });
  book.chapters.forEach((c, i) => {
    manifest.push(`<item id="c${i + 1}" href="${c.file}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="c${i + 1}"/>`);
    files.push({ name: 'OEBPS/' + c.file, data: enc.encode(c.html) });
  });
  book.images.forEach((im, i) => {
    const type = im.name.endsWith('.jpg') ? 'image/jpeg' : 'image/png';
    manifest.push(`<item id="i${i + 1}" href="${im.name}" media-type="${type}"/>`);
  });
  for (const im of book.images) files.push({ name: 'OEBPS/' + im.name, blob: im.blob, store: true });
  if (coverBlob) {
    manifest.push('<item id="cover" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>');
    files.push({ name: 'OEBPS/cover.jpg', blob: coverBlob, store: true });
  }

  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  files.push({ name: 'OEBPS/content.opf', data: enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">${id}</dc:identifier>
<dc:title>${esc(title)}</dc:title>
${book.author ? `<dc:creator>${esc(book.author)}</dc:creator>` : ''}
<dc:language>en</dc:language>
<meta property="dcterms:modified">${now}</meta>
${coverBlob ? '<meta name="cover" content="cover"/>' : ''}
</metadata>
<manifest>
${manifest.join('\n')}
</manifest>
<spine toc="ncx">
${spine.join('\n')}
</spine>
</package>`) });

  files.push({ name: 'OEBPS/nav.xhtml', data: enc.encode(navXhtml(book, title)) });
  files.push({ name: 'OEBPS/toc.ncx', data: enc.encode(ncx(book, title, id)) });
  return zip(files);
}

// nested list of the bookmarks, then the list of printed pages
function navXhtml(book, title) {
  let html = '', depth = 0;
  for (const e of book.nav) {
    const lv = Math.max(1, Math.min(e.level, depth + 1));
    if (lv > depth) { html += '<ol>'; depth++; }
    else { html += '</li>'; while (depth > lv) { html += '</ol></li>'; depth--; } }
    html += `<li><a href="${e.href}">${esc(e.title)}</a>`;
  }
  if (depth) { html += '</li>'; while (depth > 1) { html += '</ol></li>'; depth--; } html += '</ol>'; }
  if (!book.nav.length) html = `<ol><li><a href="${book.chapters[0].file}">${esc(title)}</a></li></ol>`;
  const pages = book.pageList.map((p) => `<li><a href="${p.href}">${esc(p.label)}</a></li>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><meta charset="UTF-8"/><title>${esc(title)}</title></head>
<body>
<nav epub:type="toc" id="toc"><h1>Contents</h1>${html}</nav>
<nav epub:type="page-list" hidden=""><ol>${pages}</ol></nav>
</body>
</html>`;
}

// the older table of contents, for EPUB 2 readers
function ncx(book, title, id) {
  let n = 0, xml = '', depth = 0;
  const list = book.nav.length ? book.nav : [{ title, level: 1, href: book.chapters[0].file }];
  for (const e of list) {
    const lv = Math.max(1, Math.min(e.level, depth + 1));
    while (depth >= lv) { xml += '</navPoint>'; depth--; }
    n++;
    xml += `<navPoint id="np${n}" playOrder="${n}"><navLabel><text>${esc(e.title)}</text></navLabel><content src="${e.href}"/>`;
    depth = lv;
  }
  while (depth > 0) { xml += '</navPoint>'; depth--; }
  return `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="${id}"/></head>
<docTitle><text>${esc(title)}</text></docTitle>
<navMap>${xml}</navMap>
</ncx>`;
}

// ---------- ZIP ----------

async function deflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

async function zip(files) {
  const parts = [], central = [];
  let offset = 0;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const raw = f.data || new Uint8Array(await f.blob.arrayBuffer());
    const data = f.store ? raw : await deflate(raw);
    const method = f.store ? 0 : 8;
    const name = enc.encode(f.name);
    const crc = crc32(raw);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
    h.setUint16(8, method, true); h.setUint16(10, time, true); h.setUint16(12, date, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, raw.length, true);
    h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    parts.push(h, name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, method, true); c.setUint16(12, time, true); c.setUint16(14, date, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, raw.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    central.push(c, name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((n, p) => n + p.byteLength, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, size, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, e], { type: 'application/epub+zip' });
}
