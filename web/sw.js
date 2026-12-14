/*
 * オフラインでもアプリを開けるようにする Service Worker。
 * 画面のファイルだけを端末に保存する（測定データは app.js が別に保存する）。
 * 方式：保存済みのファイルですぐ表示し、裏で最新版を取り直す。次に開いたとき新しい版になる。
 */
var VERSION = 'v6';
var CACHE = 'physical-' + VERSION;
var FILES = [
  './', 'index.html', 'styles.css', 'app.js', 'calc.js', 'config.js', 'lib/chart.umd.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('physical-') === 0 && k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // API（script.google.com）は扱わない
  // アプリの画面（/ と index.html）だけを保存した index.html で開く。setup.html など他のページはそのまま
  var appPage = req.mode === 'navigate' && /\/(index\.html)?$/.test(url.pathname);
  if (req.mode === 'navigate' && !appPage) return;
  var key = appPage ? 'index.html' : req;
  event.respondWith(caches.open(CACHE).then(function (cache) {
    return cache.match(key, { ignoreSearch: appPage }).then(function (hit) {
      var fresh = fetch(req).then(function (res) {
        if (res && res.ok) cache.put(key, res.clone());
        return res;
      }).catch(function () { return hit; });
      return hit || fresh;
    });
  }));
});
