// 離線快取：App 本體 + CDN 套件。更新檔案後把版本號 +1
const CACHE = 'ledger-v13';
const SHELL = [
  './', './index.html', './manifest.webmanifest', './css/app.css?v=6',
  './js/app.js', './js/db.js', './js/util.js', './js/categories.js', './js/budget-calc.js',
  './js/invoice-qr.js', './js/ai-ocr.js', './js/photos.js', './js/rules.js', './js/recurring.js',
  './js/views/add.js', './js/views/list.js', './js/views/stats.js', './js/views/budget.js',
  './js/backup.js', './js/views/settings.js', './js/views/scan.js', './js/views/tx-form.js', './js/views/manage.js',
  './js/vendor/anthropic-sdk-1.20.0.mjs',
  './icons/icon-192.png', './icons/icon-512.png',
  'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js',
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.hostname === 'api.anthropic.com') return;
  // 先用網路（拿到最新版），失敗再用快取
  e.respondWith(
    fetch(e.request).then(res => {
      if (res.ok && (url.origin === location.origin || url.hostname.endsWith('jsdelivr.net'))) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
