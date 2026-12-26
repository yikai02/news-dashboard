/* Kyle's News Lightweight PWA Service Worker (Offline Shell + Fresh-First Data, v3) */
const CACHE_NAME = "kyles-news-shell-v3";
const CORE_ASSETS = [
  "./",
  "./tokens.css",
  "./base.css",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-192.png",
];

function buildOfflineDocumentResponse() {
  return new Response(
    `<!DOCTYPE html><html lang="zh-Hant-TW"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>Kyle’s News｜離線模式</title><style>body{margin:0;padding:2rem 1.25rem;font-family:system-ui,-apple-system,sans-serif;background:#F8F6F1;color:#1D2026;line-height:1.6}main{max-width:34rem;margin:3rem auto;border-top:3px solid #1D2026;padding-top:1rem}h1{font-size:1.4rem;margin:0 0 .5rem}p{color:#464A54;margin:0 0 1rem}button{border:1px solid #1D2026;background:transparent;color:#1D2026;padding:.45rem .9rem;font:inherit;font-weight:600;cursor:pointer}</style></head><body><main><h1>目前處於離線狀態</h1><p>Kyle’s News 尚未於此裝置快取最新頁面，請在連線恢復後重新載入。</p><button type="button" onclick="location.reload()">重新連線</button></main></body></html>`,
    {
      status: 503,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    }
  );
}

async function pruneOlderVersionedEntries(cache, targetUrl) {
  try {
    const keys = await cache.keys();
    const base = targetUrl.origin + targetUrl.pathname;
    await Promise.all(
      keys
        .filter((k) => {
          const u = new URL(k.url);
          return u.origin + u.pathname === base && k.url !== targetUrl.href && u.searchParams.has("v");
        })
        .map((k) => cache.delete(k))
    );
  } catch (_err) {
    // ignore cleanup failures
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          CORE_ASSETS.map((asset) =>
            fetch(asset, { cache: "no-cache" }).then((resp) => {
              if (resp && resp.ok && resp.type === "basic") {
                return cache.put(asset, resp);
              }
              return undefined;
            })
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isNavigate = req.mode === "navigate";
  const isDataOrDoc =
    isNavigate ||
    url.pathname.endsWith("/") ||
    url.pathname.endsWith(".html") ||
    url.pathname.endsWith(".json") ||
    url.pathname.endsWith(".xml");

  if (isDataOrDoc) {
    const normalizedKey = url.origin + url.pathname;
    const netReq = isNavigate
      ? new Request(req.url, {
          cache: "no-cache",
          credentials: "same-origin",
          headers: { Accept: req.headers.get("Accept") || "text/html" },
        })
      : new Request(req.url, { cache: "no-cache", credentials: "same-origin" });
    event.respondWith(
      fetch(netReq)
        .then((resp) => {
          if (resp && resp.ok && resp.type === "basic") {
            const copy = resp.clone();
            caches
              .open(CACHE_NAME)
              .then((c) => c.put(normalizedKey, copy))
              .catch(() => {});
          }
          return resp;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          const cached =
            (await cache.match(normalizedKey)) ||
            (await cache.match(req)) ||
            (isNavigate ? await cache.match("./") : null);
          if (cached) return cached;
          if (isNavigate) return buildOfflineDocumentResponse();
          if (url.pathname.endsWith(".xml")) {
            return new Response('<?xml version="1.0" encoding="UTF-8"?><error>offline</error>', {
              status: 503,
              headers: { "Content-Type": "application/xml; charset=utf-8" },
            });
          }
          return new Response(JSON.stringify({ error: "offline" }), {
            status: 503,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        })
    );
    return;
  }

  // 版本化靜態資源（?v=hash）：命中即秒開，不命中則網路更新並淘汰舊版 hash
  const isVersionedAsset = url.searchParams.has("v");
  const baseKey = url.origin + url.pathname;

  if (isVersionedAsset) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const exactCached = await cache.match(req);
        if (exactCached) return exactCached;
        try {
          const resp = await fetch(req);
          if (resp && resp.ok && resp.type === "basic") {
            cache.put(req, resp.clone()).catch(() => {});
            cache.put(baseKey, resp.clone()).catch(() => {});
            pruneOlderVersionedEntries(cache, url);
          }
          return resp;
        } catch (_err) {
          return (await cache.match(baseKey)) || Response.error();
        }
      })
    );
    return;
  }

  // 非版本化靜態資源：Stale-While-Revalidate
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(req);
      const netPromise = fetch(req)
        .then((resp) => {
          if (resp && resp.ok && resp.type === "basic") {
            cache.put(req, resp.clone()).catch(() => {});
          }
          return resp;
        })
        .catch(() => cached);
      return cached || netPromise || Response.error();
    })
  );
});
