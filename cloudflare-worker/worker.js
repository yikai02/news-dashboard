/**
 * Cloudflare Worker for Kyle's News
 * 1. 方案 A 輕量保底排程：台灣時間 08:00、09:45、14:00、20:30 自動觸發最新即時新聞與歷史歸檔。
 * 2. 公開安全版手動重抓 API：僅接受來自白名單 Origin 的 POST /api/refresh，
 *    阻擋空白 Origin 腳本濫用，並內建「執行中去重」與「15 分鐘公開冷卻保護」。
 *
 * 所需 Secrets：
 * - GITHUB_PAT: 僅限 `yikai02/news-dashboard` 且具備 `Actions: Read and write` 權限的 Fine-grained PAT
 * - NTFY_TOPIC: 私人 ntfy 告警頻道名稱（不寫死於公開原始碼）
 */

function getGitHubHeaders(pat) {
  return {
    Authorization: `Bearer ${pat}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "Cloudflare-NewsDashboard-Trigger",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
}

function isOriginAllowed(reqOrigin, env) {
  if (!reqOrigin) return false;
  const allowedOrigin = env.ALLOWED_ORIGIN || "https://yikai02.github.io";
  return (
    reqOrigin === allowedOrigin ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(reqOrigin)
  );
}

function getCorsHeaders(request, env) {
  const allowedOrigin = env.ALLOWED_ORIGIN || "https://yikai02.github.io";
  const reqOrigin = request.headers.get("Origin") || "";
  return {
    "Access-Control-Allow-Origin": isOriginAllowed(reqOrigin, env) ? reqOrigin : allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function jsonResponse(body, status, corsHeaders) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders,
    },
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchLatestRun(env) {
  const owner = env.GITHUB_OWNER || "yikai02";
  const repo = env.GITHUB_REPO || "news-dashboard";
  const workflow = env.WORKFLOW_FILE || "update_and_deploy.yml";
  const url = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/runs?branch=main&per_page=1`;
  try {
    const resp = await fetch(url, {
      headers: getGitHubHeaders(env.GITHUB_PAT),
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
    return runs[0] || null;
  } catch {
    return null;
  }
}

async function dispatchWorkflow(env, triggerType = "scheduled") {
  const owner = env.GITHUB_OWNER || "yikai02";
  const repo = env.GITHUB_REPO || "news-dashboard";
  const workflow = env.WORKFLOW_FILE || "update_and_deploy.yml";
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

export default {
  async scheduled(_event, env) {
    if (!env.GITHUB_PAT) {
      await notifyFailure(env, 401);
      throw new Error("Missing GITHUB_PAT secret on Cloudflare Worker");
    }
    const maxAttempts = 3;
    let lastStatus = 0;
    let lastDetail = "";
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const resp = await dispatchWorkflow(env, "scheduled");
        if (resp.ok) return;
        lastStatus = resp.status;
        lastDetail = await resp.text();
        // 4xx (非 429) 為權限或設定錯誤，直接中止不重試
        if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
          break;
        }
      } catch (err) {
        lastStatus = 599;
        lastDetail = err instanceof Error ? err.message : String(err);
      }
      if (attempt < maxAttempts) {
        await sleep(attempt * 1000);
      }
    }
    await notifyFailure(env, lastStatus || 502);
    throw new Error(`GitHub dispatch failed (${lastStatus || 502}): ${lastDetail.slice(0, 240)}`);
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

    if (request.method === "GET" && (path === "/api/refresh/status" || path === "/")) {
      const latest = await fetchLatestRun(env);
      return jsonResponse(
        {
          status: latest?.status || "idle",
          conclusion: latest?.conclusion || null,
          updatedAt: latest?.updated_at || null,
          runId: latest?.id || null,
        },
        200,
        cors
      );
    }

    if (request.method === "POST" && path === "/api/refresh") {
      const reqOrigin = request.headers.get("Origin") || "";
      if (!isOriginAllowed(reqOrigin, env)) {
        return jsonResponse({ status: "forbidden", message: "未授權的來源網域或缺少 Origin 標頭" }, 403, cors);
      }

      const cooldownSec = Math.max(300, Number(env.REFRESH_COOLDOWN_SEC || 900));
      const cooldownMin = Math.round(cooldownSec / 60);
      const latest = await fetchLatestRun(env);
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
        if (latest.conclusion === "success" && Number.isFinite(ageSec) && ageSec >= 0 && ageSec < cooldownSec) {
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
      }

      let resp;
      try {
        resp = await dispatchWorkflow(env, "manual");
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return jsonResponse(
          { status: "error", code: 504, message: "雲端觸發連線逾時，請稍後重試", detail: detail.slice(0, 180) },
          504,
          cors
        );
      }
      if (!resp.ok) {
        const detail = await resp.text();
        return jsonResponse(
          { status: "error", code: resp.status, message: `雲端觸發失敗 (${resp.status})`, detail: detail.slice(0, 180) },
          502,
          cors
        );
      }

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
