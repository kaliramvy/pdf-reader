// Lets the app open without internet.
// With internet: always loads the newest version from GitHub and keeps a copy.
// Without internet: uses the saved copy.
const CACHE = 'pdf-to-epub';
const FILES = ['./', 'index.html', 'manifest.json', 'icon-192.png', 'icon-512.png',
  'app.js', 'read.js', 'layout.js', 'book.js', 'epub.js', 'png.js',
  'pdfjs/pdf.mjs', 'pdfjs/pdf.worker.min.mjs'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then(response => {
        const copy = response.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
        return response;
      })
      .catch(() => caches.match(e.request))
  );
});
