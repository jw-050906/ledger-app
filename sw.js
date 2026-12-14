// 離線快取：App 本體 + CDN 套件。版本號在 version.js，發佈新版時改那裡
// （瀏覽器檢查更新時也會比對 importScripts 載入的檔案，所以只改 version.js 也會被當成新版）
importScripts('./version.js');
const CACHE = 'ledger-' + self.APP_VERSION;
const SHELL = [
  './', './index.html', './version.js', './manifest.webmanifest', './css/app.css?v=14',
  './js/app.js', './js/db.js', './js/util.js', './js/categories.js', './js/budget-calc.js',
  './js/invoice-qr.js', './js/ai-ocr.js', './js/photos.js', './js/rules.js', './js/recurring.js',
  './js/views/add.js', './js/views/list.js', './js/views/stats.js', './js/views/budget.js',
  './js/backup.js', './js/restore.js', './js/csv.js', './js/update.js', './js/views/settings.js', './js/views/scan.js', './js/views/tx-form.js', './js/views/manage.js',
  './js/accounts.js', './js/views/accounts.js', './js/views/pay-picker.js',
  './js/invest-calc.js', './js/invest.js', './js/finmind.js', './js/views/invest.js',
  './js/vendor/anthropic-sdk-1.20.0.mjs',
  './icons/icon-192.png', './icons/icon-512.png',
  'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js',
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js',
];

self.addEventListener('install', e => {
  // cache: 'reload'：不用瀏覽器暫存的舊檔，確保快取到的是這個版本的檔案
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Claude API 與 FinMind（網址裡有 token）直接連線，不經過 Service Worker、也不快取
  if (e.request.method !== 'GET' || url.hostname === 'api.anthropic.com' || url.hostname === 'api.finmindtrade.com') return;
  // 先用網路（拿到最新版），失敗再用快取。
  // 本站的檔案加上 no-cache：每次向伺服器確認有沒有變（沒變只回很小的 304），不會用到暫存 10 分鐘的舊檔，
  // 也就不會出現「舊的 index.html 配上新的程式」。
  // 打開 App 本身的換頁請求不能直接改設定，所以用網址重新發一個請求（不自動跟隨轉址，避免回覆被拒）。
  const sameOrigin = url.origin === location.origin;
  const net = !sameOrigin ? fetch(e.request)
    : e.request.mode === 'navigate'
      ? fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin', redirect: 'manual' })
      : fetch(e.request, { cache: 'no-cache' });
  e.respondWith(
    net.then(res => {
      // 只快取完整的 200 回應（轉址、部分內容 206 等都不存）
      if (res.status === 200 && (sameOrigin || url.hostname.endsWith('jsdelivr.net'))) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});

// 網頁詢問目前這個 Service Worker 的版本（用來判斷要不要顯示「有新版本」）
self.addEventListener('message', e => {
  if (e.data === 'version') e.ports[0]?.postMessage(self.APP_VERSION);
});
