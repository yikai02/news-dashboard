/**
 * Cloudflare Worker Cron Trigger for Kyle's News
 * 準時於台灣時間 07:30、09:15、09:40、10:30~15:30 每小時、16:00、18:00、20:00、21:30、23:30
 * 透過 GitHub workflow_dispatch API 觸發更新，繞過 GitHub Actions 免費排程佇列延遲。
 *
 * 所需環境變數／Secret：
 * - GITHUB_PAT: 僅限 `yikai02/news-dashboard` 且僅需 `Actions: Read and write` 權限的 Fine-grained PAT
 */
function resolveTaiwanEdition(scheduledTime) {
  const dt = new Date(scheduledTime || Date.now());
  const twHour = (dt.getUTCHours() + 8) % 24;
  return twHour >= 5 && twHour < 13 ? "morning" : "evening";
}

function shouldAlertFailure(scheduledTime, status) {
  if (status === 401 || status === 403) return true;
  const dt = new Date(scheduledTime || Date.now());
  const twHour = (dt.getUTCHours() + 8) % 24;
  return twHour === 7 || twHour === 9 || twHour === 16;
}

async function notifyFailure(env, status, detail) {
  const topic = env.NTFY_TOPIC || "kyle-anti-0910";
  const hint =
    status === 401 || status === 403
      ? "GitHub Fine-grained PAT 可能已過期或權限失效，請更新 Cloudflare Secret (GITHUB_PAT)。"
      : `GitHub API 回傳錯誤 (${status})。`;
  try {
    await fetch(`https://ntfy.sh/${topic}`, {
      method: "POST",
      headers: {
        Title: "Kyles News Cron Alert",
        Priority: "high",
        Tags: "warning,key",
        Click: "https://github.com/settings/personal-access-tokens",
      },
      body: `Cloudflare 準點排程觸發失敗（HTTP ${status}）：${hint}（GitHub 備援排程將自動接手補跑）`,
    });
  } catch {
    // 忽略通知端短暫網路錯誤，維持原本錯誤回報
  }
}

export default {
  async scheduled(event, env) {
    const edition = resolveTaiwanEdition(event.scheduledTime);
    const owner = env.GITHUB_OWNER || "yikai02";
    const repo = env.GITHUB_REPO || "news-dashboard";
    const workflow = env.WORKFLOW_FILE || "update_and_deploy.yml";

    if (!env.GITHUB_PAT) {
      if (shouldAlertFailure(event.scheduledTime, 401)) {
        await notifyFailure(env, 401, "Missing GITHUB_PAT");
      }
      throw new Error("Missing GITHUB_PAT secret on Cloudflare Worker");
    }

    const url = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/dispatches`;
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.GITHUB_PAT}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "Cloudflare-NewsDashboard-Cron",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ref: "main",
        inputs: { edition },
      }),
    });

    if (!resp.ok) {
      const detail = await resp.text();
      if (shouldAlertFailure(event.scheduledTime, resp.status)) {
        await notifyFailure(env, resp.status, detail);
      }
      throw new Error(`GitHub dispatch failed (${resp.status}): ${detail}`);
    }
  },
};
