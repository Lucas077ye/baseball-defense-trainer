// 由 scripts/build-sw.mjs 注入 buildId 与预缓存清单；勿在开发环境注册。
const BUILD_ID = '__BUILD_ID__';
const PRECACHE = __PRECACHE__;
const NAMESPACE = 'baseball-tactics-pwa';
const SCOPE_URL = new URL(self.registration.scope);
const SCOPE_PATH = SCOPE_URL.pathname;
const CACHE_NAME = `${NAMESPACE}:${SCOPE_PATH}:${BUILD_ID}`;
const ACTIVE_MARKER = `${NAMESPACE}:${SCOPE_PATH}:active-marker`;
const PRECACHE_URLS = PRECACHE.map((path) => new URL(path, self.registration.scope).href);

async function appCaches() {
  const keys = await caches.keys();
  return keys.filter((key) => key.startsWith(`${NAMESPACE}:${SCOPE_PATH}:`) && key !== ACTIVE_MARKER);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      await cache.addAll(PRECACHE_URLS);
    } catch (error) {
      await caches.delete(CACHE_NAME);
      throw error;
    }
    let previous = null;
    try {
      const marker = await caches.open(ACTIVE_MARKER);
      const stored = await marker.match(new URL('__active__', self.registration.scope));
      if (stored) previous = await stored.text();
    } catch { previous = null; }
    if (previous && !(await appCaches()).includes(previous)) previous = null;
    await cache.put(new Request(new URL('__meta__', self.registration.scope)), new Response(JSON.stringify({ previous }), { headers: { 'content-type': 'application/json' } }));
    // 不调用 skipWaiting：新版本等待用户明确更新。
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    let previous = null;
    try {
      const meta = await cache.match(new URL('__meta__', self.registration.scope));
      if (meta) previous = (await meta.json()).previous ?? null;
    } catch { /* 忽略 meta 损坏 */ }
    const keep = new Set([CACHE_NAME, previous].filter(Boolean));
    for (const key of await appCaches()) {
      if (!keep.has(key)) await caches.delete(key);
    }
    const marker = await caches.open(ACTIVE_MARKER);
    await marker.put(new URL('__active__', self.registration.scope), new Response(CACHE_NAME));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(SCOPE_PATH)) return;
  event.respondWith((async () => {
    const current = await caches.open(CACHE_NAME);
    if (request.mode === 'navigate') {
      // 导航只使用当前版本 app shell，绝不读取旧版/无关 cache。
      const shell = await current.match(new URL('index.html', self.registration.scope));
      if (shell) return shell;
      return fetch(request);
    }
    // 仅本 app 的静态预缓存资源忽略 Vary（Origin 变体）：URL/query 仍精确。
    const precached = PRECACHE_URLS.includes(request.url);
    if (precached) {
      const fresh = await current.match(request, { ignoreVary: true });
      if (fresh) return fresh;
    }
    // 旧 hash 资源只从明确保留的 previous 版本回退；范围限定 owned cache 的真实键。
    try {
      const meta = await current.match(new URL('__meta__', self.registration.scope));
      const previous = meta ? (await meta.json()).previous : null;
      if (previous && (await appCaches()).includes(previous) && request.url !== new URL('__meta__', self.registration.scope).href) {
        const old = await caches.open(previous);
        const cached = await old.match(request, { ignoreVary: true });
        if (cached) return cached;
      }
    } catch { /* 无 previous 可用 */ }
    return fetch(request);
  })());
});
self.addEventListener('message', (event) => {
  const data = event.data ?? {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'GET_BUILD_ID') {
    event.source?.postMessage({ type: 'BUILD_ID', buildId: BUILD_ID });
    return;
  }
  if (data.type === 'REPAIR_CACHE') {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE_NAME);
      const missing = [];
      for (const url of PRECACHE_URLS) {
        if (!(await cache.match(url))) missing.push(url);
      }
      let ok = true;
      try {
        await cache.addAll(missing);
      } catch {
        ok = false;
      }
      const port = event.ports?.[0];
      port?.postMessage({ type: 'REPAIR_STATUS', ok, buildId: BUILD_ID, remaining: ok ? [] : missing });
    })());
    return;
  }
  if (data.type === 'VERIFY_CACHE') {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE_NAME);
      const results = await Promise.all(PRECACHE_URLS.map((url) => cache.match(url).then(Boolean)));
      const missing = PRECACHE_URLS.filter((_, index) => !results[index]);
      const port = event.ports?.[0];
      port?.postMessage({ type: 'CACHE_STATUS', buildId: BUILD_ID, ok: missing.length === 0, missing });
    })());
  }
});