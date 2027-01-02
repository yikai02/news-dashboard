/* Kyle's News Lightweight PWA Service Worker (Offline Shell + 2.5s Lie-Fi Race + Fresh-First Data, v7) */
const CACHE_NAME = "kyles-news-shell-v7";
const NETWORK_TIMEOUT_MS = 2500;
const CORE_SHELL_ASSETS = [
  "./",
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

function tagOfflineCacheResponse(resp) {
  if (!resp) return resp;
  try {
    const headers = new Headers(resp.headers);
    headers.set("X-Kyles-Offline-Cache", "1");
    return new Response(resp.body, {
      status: resp.status,
      statusText: resp.statusText,
      headers,
    });
  } catch (_err) {
    return resp;
  }
}

function fetchWithTimeout(request, timeoutMs) {
  if (typeof AbortController === "undefined") {
    return fetch(request);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(request, { signal: controller.signal }).finally(() => {
    clearTimeout(timer);
  });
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

function extractVersionedAssetsFromHtml(htmlText) {
  const out = [];
  const re = /(?:href|src)=["'](\.\/(?:tokens\.css|base\.css|styles\.css|app\.js|manifest\.webmanifest)\?v=[a-zA-Z0-9_-]+)["']/g;
  let m;
  while ((m = re.exec(String(htmlText || "")))) {
    out.push(m[1]);
  }
  return Array.from(new Set(out));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        let discoveredVersioned = [];
        try {
          const docResp = await fetch("./", { cache: "no-cache" });
          if (docResp && docResp.ok && docResp.type === "basic") {
            const textCopy = docResp.clone();
            await cache.put("./", docResp);
            const html = await textCopy.text();
            discoveredVersioned = extractVersionedAssetsFromHtml(html);
          }
        } catch (_err) {
          // ignore install fetch failure
        }

        const discoveredPaths = new Set(
          discoveredVersioned.map((a) => new URL(a, self.location.href).pathname)
        );
        const assetsToCache = Array.from(
          new Set([
            ...CORE_SHELL_ASSETS.filter(
              (a) => a !== "./" && !discoveredPaths.has(new URL(a, self.location.href).pathname)
            ),
            ...discoveredVersioned,
          ])
        );

        await Promise.allSettled(
          assetsToCache.map(async (asset) => {
            const fullUrl = new URL(asset, self.location.href);
            const resp = await fetch(fullUrl.href, { cache: "no-cache" });
            if (resp && resp.ok && (resp.type === "basic" || resp.type === "default")) {
              await cache.put(fullUrl.href, resp.clone());
              if (fullUrl.searchParams.has("v")) {
                await cache.put(fullUrl.origin + fullUrl.pathname, resp);
              }
            }
          })
        );
      })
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
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached =
          (await cache.match(normalizedKey)) ||
          (await cache.match(req)) ||
          (isNavigate ? await cache.match("./") : null);

        const persistIfOk = (resp) => {
          if (resp && resp.ok && (resp.type === "basic" || resp.type === "default")) {
            const putP = cache.put(normalizedKey, resp.clone()).catch(() => {});
            if (typeof event.waitUntil === "function") event.waitUntil(putP);
          }
          return resp;
        };

        try {
          // 已有快取時啟用 2.5s Lie-Fi 網路競速逾時，避免地鐵弱網無限卡死
          const resp = cached
            ? await fetchWithTimeout(netReq, NETWORK_TIMEOUT_MS)
            : await fetch(netReq);
          return persistIfOk(resp);
        } catch (_err) {
          if (cached) return tagOfflineCacheResponse(cached);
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
        }
      })
    );
    return;
  }

  // 版本化靜態資源（?v=hash）：優先精準命中，其次回退 baseKey 並於背景更新且淘汰舊版
  const isVersionedAsset = url.searchParams.has("v");
  const baseKey = url.origin + url.pathname;

  if (isVersionedAsset) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const exactCached = await cache.match(req);
        if (exactCached) return exactCached;
        try {
          const resp = await fetch(req);
          if (resp && resp.ok && (resp.type === "basic" || resp.type === "default")) {
            const bgWork = Promise.all([
              cache.put(req, resp.clone()).catch(() => {}),
              cache.put(baseKey, resp.clone()).catch(() => {}),
              pruneOlderVersionedEntries(cache, url),
            ]);
            if (typeof event.waitUntil === "function") event.waitUntil(bgWork);
          }
          return resp;
        } catch (_err) {
          return (await cache.match(baseKey)) || Response.error();
        }
      })
    );
    return;
  }

  // 非版本化靜態資源：Stale-While-Revalidate（離線永不回傳 undefined）
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(req);
      const netPromise = fetch(req)
        .then((resp) => {
          if (resp && resp.ok && (resp.type === "basic" || resp.type === "default")) {
            const putP = cache.put(req, resp.clone()).catch(() => {});
            if (typeof event.waitUntil === "function") event.waitUntil(putP);
          }
          return resp;
        })
        .catch(() => cached || Response.error());

      if (cached) {
        if (typeof event.waitUntil === "function") event.waitUntil(netPromise);
        return cached;
      }
      return netPromise;
    })
  );
});
