/**
 * Cloudflare Worker for Kyle's News
 * 1. 輕量保底排程：台北活躍窗 08:00–20:30 每日 4 次（08:00、09:45、14:00、20:30）自動觸發更新與歷史歸檔；
 *    20:30–08:00 為夜間靜默窗。
 * 2. 安全加固版手動重抓 API：
 *    - 僅接受來自白名單 Origin 的請求（localhost 預設關閉，需 ALLOW_LOCALHOST="true" 才開啟）。
 *    - fetchLatestRun 採 fail-closed 設計（401/403/5xx/timeout 絕不放行重複派發，401/403 主動告警一次）。
 *    - 內建 15 秒 Edge Lock（caches.default + 優雅 fallback）、成功 15 分鐘冷卻、失敗 4 分鐘退避冷卻。
 *    - GET /api/refresh/status 具備 Origin/Referer 防護與 30 秒邊緣快取。
 *    - 對外錯誤回應均去除原始 GitHub API detail，避免內部資訊洩漏。
 *
 * 所需 Secrets：
 * - GITHUB_PAT: 僅限 `yikai02/news-dashboard` 且具備 `Actions: Read and write` 權限的 Fine-grained PAT
 * - NTFY_TOPIC: 私人 ntfy 告警頻道名稱（不寫死於公開原始碼）
 */

const DEFAULT_ALLOWED_ORIGIN = "https://yikai02.github.io";
const DEFAULT_SUCCESS_COOLDOWN_SEC = 900;
const DEFAULT_FAILURE_COOLDOWN_SEC = 240;
const DEFAULT_EDGE_LOCK_SEC = 15;
const DEFAULT_STATUS_CACHE_SEC = 30;
const DEFAULT_PAT_ALERT_TTL_SEC = 1800;
const MAX_RETRY_AFTER_MS = 15000;

function getGitHubHeaders(pat) {
  return {
    Authorization: `Bearer ${pat}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "Cloudflare-NewsDashboard-Trigger",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
}

function getRepoMeta(env = {}) {
  return {
    owner: env.GITHUB_OWNER || "yikai02",
    repo: env.GITHUB_REPO || "news-dashboard",
    workflow: env.WORKFLOW_FILE || "update_and_deploy.yml",
  };
}

export function isOriginAllowed(reqOrigin, env = {}) {
  if (!reqOrigin) return false;
  const allowedOrigin = env.ALLOWED_ORIGIN || DEFAULT_ALLOWED_ORIGIN;
  if (reqOrigin === allowedOrigin) return true;
  if (String(env.ALLOW_LOCALHOST || "").toLowerCase() === "true") {
    return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(reqOrigin);
  }
  return false;
}

function isRequestFromAllowedSource(request, env = {}) {
  const reqOrigin = request.headers.get("Origin") || "";
  if (reqOrigin) {
    return isOriginAllowed(reqOrigin, env);
  }
  const referer = request.headers.get("Referer") || "";
  if (referer) {
    try {
      const refOrigin = new URL(referer).origin;
      return isOriginAllowed(refOrigin, env);
    } catch {
      return false;
    }
  }
  return false;
}

function getCorsHeaders(request, env = {}) {
  const allowedOrigin = env.ALLOWED_ORIGIN || DEFAULT_ALLOWED_ORIGIN;
  const reqOrigin = request.headers.get("Origin") || "";
  return {
    "Access-Control-Allow-Origin": isOriginAllowed(reqOrigin, env) ? reqOrigin : allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function jsonResponse(body, status, corsHeaders, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseRetryAfterMs(headerVal, maxDelayMs = MAX_RETRY_AFTER_MS) {
  if (headerVal === null || headerVal === undefined) return null;
  const raw = String(headerVal).trim();
  if (!raw) return null;
  const cap = Math.max(0, Number(maxDelayMs) || MAX_RETRY_AFTER_MS);
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const sec = Number(raw);
    if (!Number.isFinite(sec)) return null;
    return Math.min(cap, Math.max(0, Math.ceil(sec * 1000)));
  }
  const parsedMs = Date.parse(raw);
  if (Number.isFinite(parsedMs)) {
    const delta = parsedMs - Date.now();
    return Math.min(cap, Math.max(0, delta));
  }
  return null;
}

function getEdgeCache() {
  try {
    if (typeof caches !== "undefined" && caches && caches.default) {
      return caches.default;
    }
  } catch {
    // Graceful fallback when Cache API is unavailable
  }
  return null;
}

async function safeCacheReadJson(cache, cacheKeyUrl) {
  if (!cache) return null;
  try {
    const hit = await cache.match(new Request(cacheKeyUrl));
    if (!hit) return null;
    const data = await hit.json();
    if (!data || typeof data !== "object") return null;
    if (typeof data.expiresAt === "number" && Date.now() >= data.expiresAt) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

async function safeCacheWriteJson(cache, cacheKeyUrl, payload, ttlSec) {
  if (!cache) return false;
  try {
    const body = JSON.stringify({
      ...payload,
      expiresAt: Date.now() + ttlSec * 1000,
    });
    const resp = new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${ttlSec}`,
      },
    });
    await cache.put(new Request(cacheKeyUrl), resp);
    return true;
  } catch {
    return false;
  }
}

async function safeCacheDelete(cache, cacheKeyUrl) {
  if (!cache) return false;
  try {
    return await cache.delete(new Request(cacheKeyUrl));
  } catch {
    return false;
  }
}

function buildInternalCacheUrls(env) {
  const { owner, repo, workflow } = getRepoMeta(env);
  const scope = `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(workflow)}`;
  return {
    lockUrl: `https://worker-internal.local/locks/refresh/${scope}`,
    statusUrl: `https://worker-internal.local/cache/status/${scope}`,
    patAlertUrl: `https://worker-internal.local/locks/pat-alert/${scope}`,
  };
}

export async function fetchLatestRun(env) {
  const { owner, repo, workflow } = getRepoMeta(env);
  const url = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/runs?branch=main&per_page=1`;
  try {
    const resp = await fetch(url, {
      headers: getGitHubHeaders(env.GITHUB_PAT),
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) {
      return {
        ok: false,
        run: null,
        status: resp.status,
        authError: resp.status === 401 || resp.status === 403,
      };
    }
    const data = await resp.json();
    const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
    return { ok: true, run: runs[0] || null, status: resp.status, authError: false };
  } catch (err) {
    const isTimeout = Boolean(err && (err.name === "TimeoutError" || err.name === "AbortError"));
    return {
      ok: false,
      run: null,
      status: isTimeout ? 504 : 502,
      authError: false,
    };
  }
}

async function dispatchWorkflow(env, triggerType = "scheduled") {
  const { owner, repo, workflow } = getRepoMeta(env);
  const url = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/dispatches`;
  return fetch(url, {
    method: "POST",
    headers: getGitHubHeaders(env.GITHUB_PAT),
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({
      ref: "main",
      inputs: { trigger: triggerType === "manual" ? "manual" : "scheduled" },
    }),
  });
}

async function notifyFailure(env, status) {
  const topic = String(env.NTFY_TOPIC || "").trim();
  if (!topic) return;
  const hint =
    status === 401 || status === 403
      ? "GitHub Fine-grained PAT 可能已過期或權限失效，請更新 Cloudflare Secret (GITHUB_PAT)。"
      : `GitHub API 回傳錯誤 (${status})。`;
  try {
    await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
      method: "POST",
      signal: AbortSignal.timeout(8000),
      headers: {
        Title: "Kyles News Cron Alert",
        Priority: "high",
        Tags: "warning,key",
        Click: "https://github.com/settings/personal-access-tokens",
      },
      body: `Cloudflare 排程觸發失敗（HTTP ${status}）：${hint}（GitHub 備援排程將自動接手補跑）`,
    });
  } catch {
    // 忽略通知端短暫網路錯誤
  }
}

async function notifyAuthFailureOnce(env, status, cache) {
  const { patAlertUrl } = buildInternalCacheUrls(env);
  const existing = await safeCacheReadJson(cache, patAlertUrl);
  if (existing) return;
  const ttlSec = Math.max(60, Number(env.PAT_ALERT_TTL_SEC || DEFAULT_PAT_ALERT_TTL_SEC));
  await safeCacheWriteJson(cache, patAlertUrl, { status, alertedAt: Date.now() }, ttlSec);
  await notifyFailure(env, status);
}

export default {
  async scheduled(_event, env) {
    if (!env.GITHUB_PAT) {
      await notifyFailure(env, 401);
      throw new Error("Missing GITHUB_PAT secret on Cloudflare Worker");
    }
    const sleepFn = typeof env.__sleep === "function" ? env.__sleep : sleep;
    const maxRetryAfterMs = Math.max(1000, Number(env.MAX_RETRY_AFTER_MS || MAX_RETRY_AFTER_MS));
    const maxAttempts = 3;
    let lastStatus = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let retryDelayMs = attempt * 1000;
      try {
        const resp = await dispatchWorkflow(env, "scheduled");
        if (resp.ok) return;
        lastStatus = resp.status;
        // 4xx (非 429) 為權限或設定錯誤，直接中止不重試
        if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
          break;
        }
        if (resp.status === 429) {
          const retryAfterMs = parseRetryAfterMs(resp.headers?.get?.("Retry-After"), maxRetryAfterMs);
          if (retryAfterMs !== null) {
            retryDelayMs = retryAfterMs;
          }
        }
      } catch {
        lastStatus = 599;
      }
      if (attempt < maxAttempts) {
        await sleepFn(retryDelayMs);
      }
    }

    await notifyFailure(env, lastStatus || 502);
    throw new Error(`GitHub dispatch failed (${lastStatus || 502})`);
  },

  async fetch(request, env) {
    const cors = getCorsHeaders(request, env);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (!env.GITHUB_PAT) {
      return jsonResponse({ status: "error", message: "Worker 尚未設定 GITHUB_PAT" }, 500, cors);
    }

    const cache = getEdgeCache();
    const { lockUrl, statusUrl } = buildInternalCacheUrls(env);

    if (request.method === "GET" && (path === "/api/refresh/status" || path === "/")) {
      if (!isRequestFromAllowedSource(request, env)) {
        return jsonResponse({ status: "forbidden", message: "未授權的來源網域或缺少 Origin 標頭" }, 403, cors);
      }

      const statusCacheSec = Math.max(5, Number(env.STATUS_CACHE_SEC || DEFAULT_STATUS_CACHE_SEC));
      const cached = await safeCacheReadJson(cache, statusUrl);
      if (cached && cached.payload) {
        const remainingSec = Math.max(1, Math.ceil((cached.expiresAt - Date.now()) / 1000));
        return jsonResponse(cached.payload, 200, cors, {
          "Cache-Control": `public, max-age=${Math.min(statusCacheSec, remainingSec)}`,
          "X-Cache": "HIT",
        });
      }

      const latestRes = await fetchLatestRun(env);
      if (!latestRes.ok) {
        if (latestRes.authError) {
          await notifyAuthFailureOnce(env, latestRes.status, cache);
        }
        const httpStatus = latestRes.status === 504 ? 504 : 502;
        return jsonResponse(
          {
            status: "error",
            code: latestRes.status,
            message: "無法取得雲端排程狀態，請稍後重試",
          },
          httpStatus,
          cors
        );
      }

      const latest = latestRes.run;
      const payload = {
        status: latest?.status || "idle",
        conclusion: latest?.conclusion || null,
        updatedAt: latest?.updated_at || null,
        runId: latest?.id || null,
      };
      await safeCacheWriteJson(cache, statusUrl, { payload }, statusCacheSec);
      return jsonResponse(payload, 200, cors, {
        "Cache-Control": `public, max-age=${statusCacheSec}`,
        "X-Cache": "MISS",
      });
    }

    if (request.method === "POST" && path === "/api/refresh") {
      const reqOrigin = request.headers.get("Origin") || "";
      if (!isOriginAllowed(reqOrigin, env)) {
        return jsonResponse({ status: "forbidden", message: "未授權的來源網域或缺少 Origin 標頭" }, 403, cors);
      }

      // 15 秒 Edge Lock：阻擋 2–10 秒 TOCTOU 視窗重複點擊派發
      const lockSec = Math.max(5, Number(env.REFRESH_LOCK_SEC || DEFAULT_EDGE_LOCK_SEC));
      const activeLock = await safeCacheReadJson(cache, lockUrl);
      if (activeLock) {
        const retryAfterSec = Math.max(1, Math.ceil((activeLock.expiresAt - Date.now()) / 1000));
        return jsonResponse(
          {
            status: "running",
            locked: true,
            retryAfterSec,
            message: "雲端已正在排隊抓取最新新聞，約 45–60 秒內自動更新",
          },
          200,
          cors
        );
      }

      const cooldownSec = Math.max(300, Number(env.REFRESH_COOLDOWN_SEC || DEFAULT_SUCCESS_COOLDOWN_SEC));
      const cooldownMin = Math.round(cooldownSec / 60);
      const failCooldownSec = Math.max(60, Number(env.FAILURE_COOLDOWN_SEC || DEFAULT_FAILURE_COOLDOWN_SEC));
      const failCooldownMin = Math.ceil(failCooldownSec / 60);

      const latestRes = await fetchLatestRun(env);
      if (!latestRes.ok) {
        if (latestRes.authError) {
          await notifyAuthFailureOnce(env, latestRes.status, cache);
        }
        const httpStatus = latestRes.status === 504 ? 504 : 502;
        return jsonResponse(
          {
            status: "error",
            code: latestRes.status,
            message: "無法驗證雲端更新狀態，請稍後重試",
          },
          httpStatus,
          cors
        );
      }

      const latest = latestRes.run;
      if (latest) {
        if (["queued", "in_progress", "waiting", "pending"].includes(latest.status)) {
          return jsonResponse(
            {
              status: "running",
              runId: latest.id,
              createdAt: latest.created_at,
              message: "雲端已正在抓取最新新聞，約 45–60 秒內自動更新",
            },
            200,
            cors
          );
        }

        const ageSec = Math.floor((Date.now() - new Date(latest.updated_at || latest.created_at).getTime()) / 1000);
        if (Number.isFinite(ageSec) && ageSec >= 0) {
          if (latest.conclusion === "success" && ageSec < cooldownSec) {
            return jsonResponse(
              {
                status: "cooldown",
                retryAfterSec: cooldownSec - ageSec,
                cooldownMin,
                lastUpdatedAt: latest.updated_at,
                message: `新聞甫於 ${cooldownMin} 分鐘內更新完成，已同步最新即時報價`,
              },
              200,
              cors
            );
          }
          if (latest.conclusion !== "success" && ageSec < failCooldownSec) {
            const retryAfterSec = failCooldownSec - ageSec;
            return jsonResponse(
              {
                status: "cooldown",
                reason: "failure_backoff",
                retryAfterSec,
                cooldownMin: failCooldownMin,
                lastUpdatedAt: latest.updated_at || latest.created_at || null,
                message: `上次雲端更新未成功，為避免重複觸發請於 ${Math.ceil(retryAfterSec / 60)} 分鐘後再試`,
              },
              200,
              cors
            );
          }
        }
      }

      // 寫入 15 秒邊緣鎖後再派發，避免併發點擊穿透
      await safeCacheWriteJson(cache, lockUrl, { lockedAt: Date.now() }, lockSec);

      let resp;
      try {
        resp = await dispatchWorkflow(env, "manual");
      } catch {
        await safeCacheDelete(cache, lockUrl);
        return jsonResponse(
          { status: "error", code: 504, message: "雲端觸發連線逾時，請稍後重試" },
          504,
          cors
        );
      }

      if (!resp.ok) {
        await safeCacheDelete(cache, lockUrl);
        if (resp.status === 401 || resp.status === 403) {
          await notifyAuthFailureOnce(env, resp.status, cache);
        }
        return jsonResponse(
          { status: "error", code: resp.status, message: "雲端觸發失敗，請稍後重試" },
          502,
          cors
        );
      }

      // 派發成功後清掉 status 30s 快取，讓前端查詢立刻看到新狀態
      await safeCacheDelete(cache, statusUrl);

      return jsonResponse(
        {
          status: "triggered",
          triggeredAt: new Date().toISOString(),
          message: "已啟動雲端抓取最新新聞，約 50 秒後自動換上",
        },
        200,
        cors
      );
    }

    return jsonResponse({ status: "not_found", message: "不支援的路徑" }, 404, cors);
  },
};
