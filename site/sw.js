/* 熟词塔 Service Worker —— 构建时由 build_pages.py 改写 BUILD_VERSION */
const BUILD_VERSION = 'v20270101-1248-4d3eb001';
const CACHE_NAME = 'shucita-' + BUILD_VERSION;

// 静态外壳：cache-first
const STATIC_ASSETS = [
  './index.html',
  './style.css',
  './engine.js',
  './app.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];
// 词库：stale-while-revalidate（有网后台更新，断网秒读缓存）
const DATA_ASSETS = [
  './data/bank_words.json',
  './data/bank_ce.json',
  './data/bank_syn.json',
  './data/bank_art.json',
  './data/bank_if.json'
];
const PRECACHE = ['./'].concat(STATIC_ASSETS, DATA_ASSETS);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(PRECACHE.map((u) => new Request(u, { cache: 'reload' })))
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.indexOf('shucita-') === 0 && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isVersionFile(url) {
  return /\/version\.json$/.test(url.pathname);
}

function isDataAsset(url) {
  return /\/data\/bank_[a-z]+\.json$/.test(url.pathname);
}

function swr(event, req) {
  return caches.open(CACHE_NAME).then((cache) =>
    cache.match(req, { ignoreSearch: true }).then((cached) => {
      const net = fetch(new Request(req.url, { cache: 'no-cache' })).then((res) => {
        if (res && res.ok) {
          cache.put(req, res.clone()).catch(() => {});
        }
        return res;
      }).catch(() => null);
      if (cached) {
        event.waitUntil(net.then(() => {}));
        return cached;
      }
      return net.then((res) => res || Response.error());
    })
  );
}

function cacheFirst(req) {
  return caches.match(req, { ignoreSearch: true }).then((cached) => {
    if (cached) return cached;
    return fetch(req).then((res) => {
      if (res && res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => Response.error());
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // version.json 只走网络，不缓存；离线时返回当前构建版本
  if (isVersionFile(url)) {
    event.respondWith(fetch(req).catch(() => new Response(JSON.stringify({ version: BUILD_VERSION }), {
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    })));
    return;
  }

  // 词库：stale-while-revalidate
  if (isDataAsset(url)) {
    event.respondWith(swr(event, req));
    return;
  }

  // 页面导航：cache-first（预缓存的 ./index.html）
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put('./index.html', copy)).catch(() => {});
          }
          return res;
        }).catch(() => caches.match('./'));
      })
    );
    return;
  }

  // HTML/CSS/JS/图标：cache-first
  event.respondWith(cacheFirst(req));
});
