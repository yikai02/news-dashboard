/* 現代商業與深度時事新聞儀表板 — 前端資料綁定與互動控制器 (Vanilla JS) */
(function () {
  "use strict";

  const THEME_STORAGE_KEY = "kyles-news-theme";
  const MARKETS_STORAGE_KEY = "kyles-news-hide-markets";

  function getStoredMarketsCollapsed() {
    try {
      return localStorage.getItem(MARKETS_STORAGE_KEY) === "1";
    } catch (_err) {
      return false;
    }
  }

  const state = {
    payload: null,
    editionMarketsCache: {},
    tab: "all",
    marketScope: "all",
    heatmapSource: "AllUSA",
    heatmapCollapsed: false,
    query: "",
    editionOverride: null,
    expandedIds: new Set(),
    archive: null,
    archiveLoading: false,
    archiveError: "",
    archiveMonth: "all",
    archiveSection: "all",
    archiveExpandAll: false,
    marketsCollapsed: getStoredMarketsCollapsed(),
    lastCheckedAt: Date.now(),
  };

  function getStoredTheme() {
    try {
      const val = localStorage.getItem(THEME_STORAGE_KEY);
      return val === "dark" || val === "light" ? val : null;
    } catch (_err) {
      return null;
    }
  }

  function getEffectiveTheme() {
    const stored = getStoredTheme();
    if (stored) return stored;
    const attr = document.documentElement.getAttribute("data-theme");
    if (attr === "dark" || attr === "light") return attr;
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      return "dark";
    }
    return "light";
  }

  function applyTheme(theme, persist) {
    const mode = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", mode);
    const metaTheme = document.getElementById("meta-theme-color");
    if (metaTheme) {
      metaTheme.setAttribute("content", mode === "dark" ? "#181A20" : "#F8F6F1");
    }
    if (persist) {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, mode);
      } catch (_err) {
        // ignore storage errors
      }
    }
    const btn = document.getElementById("theme-toggle");
    if (btn) {
      const isDark = mode === "dark";
      btn.setAttribute("aria-pressed", isDark ? "true" : "false");
      btn.setAttribute("title", isDark ? "切換至淺色報紙主題" : "切換至深色報版主題");
      const icon = btn.querySelector("[data-theme-icon]");
      const label = btn.querySelector("[data-theme-label]");
      if (icon) icon.textContent = isDark ? "☀" : "☾";
      if (label) label.textContent = isDark ? "淺色" : "深色";
    }
    syncTradingViewHeatmapTheme(mode);
  }

  function formatCompactUpdated(dateStr, updatedAt) {
    const u = String(updatedAt || "").trim();
    if (!u) return "";
    if (dateStr && u.startsWith(`${dateStr} `)) {
      return `${u.slice(dateStr.length + 1)} 更新`;
    }
    const m = u.match(/^\d{4}-(\d{2}-\d{2}\s+\d{2}:\d{2})/);
    if (m) return `${m[1]} 更新`;
    return `${u} 更新`;
  }

  function formatRelativeAge(isoStr) {
    if (!isoStr) return "";
    try {
      const ts = new Date(isoStr).getTime();
      if (Number.isNaN(ts)) return "";
      const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
      if (diffMin < 2) return "剛剛";
      if (diffMin < 60) return `${diffMin} 分前`;
      const hrs = Math.floor(diffMin / 60);
      if (hrs < 24) return `${hrs} 小時前`;
      return `${Math.floor(hrs / 24)} 天前`;
    } catch (_err) {
      return "";
    }
  }

  function updateFreshnessLabel() {
    const el = document.getElementById("masthead-freshness");
    if (!el || !state.payload) return;
    const rel = formatRelativeAge(state.payload.generatedAt);
    el.textContent = rel ? `· ${rel}` : "";
  }

  function escapeHtml(raw) {
    return String(raw ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatTime(isoStr) {
    if (!isoStr) return "今日更新";
    try {
      const d = new Date(isoStr);
      if (Number.isNaN(d.getTime())) return String(isoStr);
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      const dd = String(d.getDate()).padStart(2, "0");
      const hh = String(d.getHours()).padStart(2, "0");
      const min = String(d.getMinutes()).padStart(2, "0");
      return `${mm}/${dd} ${hh}:${min}`;
    } catch (_err) {
      return String(isoStr);
    }
  }

  function formatNumber(val, digits) {
    const num = Number(val);
    if (!Number.isFinite(num)) return String(val ?? "—");
    const d = typeof digits === "number" ? digits : 2;
    if (d === 0 && Math.abs(num) >= 10000) {
      return Math.round(num).toLocaleString("en-US");
    }
    return num.toFixed(d);
  }

  function buildSparklineSvg(history, label, isUp, market) {
    const pts = Array.isArray(history)
      ? history.map(Number).filter((n) => Number.isFinite(n))
      : [];
    if (pts.length < 2) return "";
    const w = 56;
    const h = 20;
    const pad = 2.0;
    const min = Math.min(...pts);
    const max = Math.max(...pts);
    const span = max - min || 1;
    const coords = pts.map((v, i) => {
      const x = pad + (i / (pts.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - min) / span) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const last = coords[coords.length - 1].split(",");
    const strokeVar =
      market === "tw"
        ? isUp
          ? "var(--color-error)"
          : "var(--color-accent)"
        : isUp
        ? "var(--color-accent)"
        : "var(--color-ink-2)";
    return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeHtml(label)} 近期走勢">
      <title>${escapeHtml(label)} 近期走勢（最低 ${min}，最高 ${max}）</title>
      <polyline fill="none" stroke="${strokeVar}" stroke-width="1.5" points="${coords.join(" ")}" />
      <circle cx="${last[0]}" cy="${last[1]}" r="2.0" fill="${strokeVar}" />
    </svg>`;
  }

  function renderMarketCell(item, cellClass) {
    const digits = typeof item.digits === "number" ? item.digits : 2;
    const valStr = formatNumber(item.value, digits);
    const chg = Number(item.change || 0);
    const pct = Number(item.changePct || 0);
    const sign = chg > 0 ? "+" : "";
    const trend = chg > 0 ? "up" : chg < 0 ? "down" : "flat";
    const marketAttr = item.market ? ` data-market="${escapeHtml(item.market)}"` : "";
    const symbolHtml =
      item.symbol && item.symbol !== "NDC"
        ? `<code class="market-cell__symbol">${escapeHtml(item.symbol)}</code>`
        : "";
    const deltaText = item.light
      ? `${item.light}（${sign}${formatNumber(chg, digits)} ${item.unit || ""}）`
      : `${sign}${formatNumber(chg, digits)} (${sign}${pct.toFixed(2)}%)`;
    const spark = buildSparklineSvg(item.history, item.label, chg >= 0, item.market);
    return `<article class="${escapeHtml(cellClass)}"${marketAttr}>
      <div class="macro-cell__main">
        <div class="macro-cell__title-row">
          <p class="market-cell__name">${escapeHtml(item.label)}</p>
          ${symbolHtml}
        </div>
        <div class="macro-cell__value-row">
          <span class="macro-cell__value">${escapeHtml(valStr)}</span>
          ${item.unit ? `<span class="macro-cell__unit">${escapeHtml(item.unit)}</span>` : ""}
        </div>
        <div class="${escapeHtml(cellClass)}__delta" data-trend="${trend}">${escapeHtml(deltaText)}</div>
      </div>
      <div class="macro-cell__spark">
        ${spark}
        <span class="macro-cell__asof">${escapeHtml(item.asOf || "")}</span>
      </div>
    </article>`;
  }

  function renderMacroBar(payload) {
    const container = document.getElementById("macro-grid");
    const items =
      payload?.macro_indicators ||
      payload?.macro?.macro_indicators ||
      payload?.macro?.items ||
      [];
    if (!container || !Array.isArray(items)) return;
    container.innerHTML = items.map((item) => renderMarketCell(item, "macro-cell")).join("");
  }

  function renderMarketFocus(payload, activeEditionKey) {
    const section = document.getElementById("market-focus-section");
    const headingEl = document.getElementById("market-focus-heading");
    const noteEl = document.getElementById("market-focus-note");
    const idxGrid = document.getElementById("market-focus-indices");
    const stkGrid = document.getElementById("market-focus-stocks");
    if (!section || !idxGrid || !stkGrid || !payload) return;

    const edMap =
      payload.edition_markets ||
      payload.macro?.edition_markets ||
      state.editionMarketsCache ||
      {};
    if (edMap && (edMap.morning || edMap.evening)) {
      state.editionMarketsCache = { ...state.editionMarketsCache, ...edMap };
    }

    const key = activeEditionKey === "evening" ? "evening" : "morning";
    let groupData = edMap[key] || state.editionMarketsCache[key];

    if ((!groupData || !Array.isArray(groupData.items)) && Array.isArray(payload.market_focus)) {
      groupData = {
        edition: key,
        items: payload.market_focus,
        indices: payload.market_focus.filter((x) => x.group === "index"),
        stocks: payload.market_focus.filter((x) => x.group !== "index"),
      };
    }

    if (!groupData || !Array.isArray(groupData.items) || groupData.items.length === 0) {
      section.hidden = true;
      return;
    }

    section.hidden = false;
    const isTw = key === "evening";
    section.setAttribute("data-market-convention", isTw ? "tw" : "us");

    if (headingEl) {
      headingEl.textContent =
        groupData.title ||
        (isTw
          ? "台股收盤與核心權值表現（晚報焦點）"
          : "美股收盤與科技巨頭表現（晨報焦點）");
    }
    if (noteEl) {
      noteEl.textContent =
        groupData.description ||
        (isTw
          ? "涵蓋台灣加權、櫃買指數與核心 ETF／權值股（台股慣例：漲紅跌綠）"
          : "涵蓋標普 500、那斯達克、費半、道瓊指數與美股科技 ADR（+ 上漲 / - 下跌）");
    }

    const indices = Array.isArray(groupData.indices)
      ? groupData.indices
      : groupData.items.filter((x) => x.group === "index");
    const rawStocks = Array.isArray(groupData.stocks)
      ? groupData.stocks
      : groupData.items.filter((x) => x.group !== "index");
    const featuredStocks = rawStocks.filter((x) => x.featured);
    const stocks = featuredStocks.length > 0 ? featuredStocks : rawStocks.slice(0, 8);

    idxGrid.setAttribute("data-cols", indices.length <= 2 ? "2" : "4");
    idxGrid.innerHTML = indices.map((item) => renderMarketCell(item, "market-cell")).join("");

    stkGrid.setAttribute("data-cols", stocks.length === 6 ? "3" : stocks.length <= 2 ? "2" : "4");
    stkGrid.innerHTML = stocks.map((item) => renderMarketCell(item, "market-cell")).join("");
  }

  function renderYutinghaoBriefing(payload) {
    const sec = document.getElementById("yutinghao-section");
    const brief = payload?.yutinghaoBriefing;
    if (!sec || !brief || !brief.latest) return;

    const latest = brief.latest;
    const chUrl = brief.channelUrl || "https://www.youtube.com/@yutinghaofinance";
    const liveUrl = brief.liveStreamUrl || `${chUrl}/streams`;
    const podUrl =
      brief.podcastUrl ||
      "https://podcasts.apple.com/tw/podcast/%E6%B8%B8%E5%BA%AD%E7%9A%93%E7%9A%84%E8%B2%A1%E7%B6%93%E7%9A%93%E8%A7%92/id1488295306";
    const outlineHtml = latest.outlineIntro
      ? `<p class="yutinghao-outline">${escapeHtml(latest.outlineIntro)}</p>`
      : "";
    const ptsHtml = (latest.summaryPoints || [])
      .map((p) => `<li>${escapeHtml(p)}</li>`)
      .join("");
    const chapHtml = (latest.chapters || [])
      .map(
        (c) =>
          `<li><a href="${escapeHtml(c.url)}" target="_blank" rel="noopener noreferrer"><code class="yutinghao-time">${escapeHtml(c.time)}</code><span>${escapeHtml(c.label)}</span></a></li>`
      )
      .join("");
    const recHtml = (brief.recent || [])
      .slice(0, 3)
      .map(
        (ep) =>
          `<li><a href="${escapeHtml(ep.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ep.title)}</a><span class="yutinghao-recent__date">${escapeHtml(ep.publishedAt || "")}</span></li>`
      )
      .join("");

    sec.innerHTML = `<div class="macro-section__head">
      <h2 id="yutinghao-heading">游庭皓的財經皓角｜早晨財經速解讀</h2>
      <p class="macro-section__note">${escapeHtml(brief.programName || "平日 08:30 至 09:00 直播")}</p>
    </div>
    <div class="yutinghao-grid">
      <article class="yutinghao-lead">
        <h3><a href="${escapeHtml(latest.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(latest.title)}</a></h3>
        <p class="yutinghao-meta">發布：${escapeHtml(latest.publishedAt || "")} ｜ ${escapeHtml(brief.channelName || "游庭皓的財經皓角")}</p>
        ${outlineHtml}
        <ul class="yutinghao-summary">${ptsHtml}</ul>
        <div class="yutinghao-actions">
          <a class="yutinghao-btn" href="${escapeHtml(latest.url)}" target="_blank" rel="noopener noreferrer">觀看本集回放</a>
          <a class="yutinghao-btn yutinghao-btn--secondary" href="${escapeHtml(liveUrl)}" target="_blank" rel="noopener noreferrer">前往頻道直播間</a>
          <a class="yutinghao-btn yutinghao-btn--secondary" href="${escapeHtml(podUrl)}" target="_blank" rel="noopener noreferrer">收聽 Podcast</a>
        </div>
      </article>
      <aside class="yutinghao-chapters" aria-label="財經皓角章節與近期節目">
        ${chapHtml ? `<div class="yutinghao-block"><h4>時間軸重點跳轉</h4><ul class="yutinghao-chapter-list">${chapHtml}</ul></div>` : ""}
        ${recHtml ? `<details class="yutinghao-archive"><summary>近期節目存檔（${Math.min(3, (brief.recent || []).length)} 集）</summary><ul class="yutinghao-recent-list">${recHtml}</ul></details>` : ""}
      </aside>
    </div>`;
  }

  function renderFactLedgerFigure(story) {
    const facts = Array.isArray(story.core_facts) ? story.core_facts : [];
    const cells = facts.slice(0, 3).map((f, idx) => {
      const metric = f.metric ? f.metric : `核心事實 0${idx + 1}`;
      const confirmed = Array.isArray(f.confirmed_by) ? f.confirmed_by.join("、") : story.source;
      return `<div class="fact-ledger-figure__cell">
        <dt>交叉核實：${escapeHtml(confirmed)}</dt>
        <dd>${escapeHtml(metric)}</dd>
      </div>`;
    });
    return `<div class="fact-ledger-figure" role="group" aria-label="核心數據摘要">
      <p class="fact-ledger-figure__title">核心數據摘要</p>
      <dl class="fact-ledger-figure__grid">${cells.join("")}</dl>
    </div>`;
  }

  function renderLeadMedia(story) {
    if (!story.imageUrl) {
      return renderFactLedgerFigure(story);
    }
    const credit = story.imageCredit || story.source || "原始媒體";
    return `<figure class="lead-story__media">
      <img src="${escapeHtml(story.imageUrl)}" alt="${escapeHtml(story.title)}" loading="eager" decoding="async" data-fallback-story="${escapeHtml(story.id)}" />
      <figcaption>圖／${escapeHtml(credit)}</figcaption>
    </figure>`;
  }

  function renderFactcheckDrawer(story, isOpen) {
    const sb = story.scoreBreakdown || {};
    const facts = Array.isArray(story.core_facts) ? story.core_facts : [];
    const perspectives = Array.isArray(story.media_perspectives) ? story.media_perspectives : [];
    const sources = Array.isArray(story.sources) ? story.sources : [];
    const drawerId = `drawer-${story.id}`;

    return `<div class="factcheck-disclosure">
      <button type="button" class="factcheck-toggle" data-toggle-story="${escapeHtml(story.id)}" aria-expanded="${isOpen ? "true" : "false"}" aria-controls="${escapeHtml(drawerId)}">
        <span>檢視事實查核與原始出處（${sources.length} 家）</span>
        <span data-toggle-label>${isOpen ? "收合" : "展開"}</span>
      </button>
      <div id="${escapeHtml(drawerId)}" class="factcheck-drawer" data-open="${isOpen ? "true" : "false"}">
        <div class="factcheck-drawer__inner">
          <div class="factcheck-drawer__content">
            <dl class="score-breakdown" aria-label="四維度評分拆解">
              <div>
                <dt>跨媒體共鳴 (35%)</dt>
                <dd>${escapeHtml(sb.resonance ?? 0)} / 35</dd>
              </div>
              <div>
                <dt>實質結構影響 (35%)</dt>
                <dd>${escapeHtml(sb.impact ?? 0)} / 35</dd>
              </div>
              <div>
                <dt>數據事實密度 (20%)</dt>
                <dd>${escapeHtml(sb.data ?? 0)} / 20</dd>
              </div>
              <div>
                <dt>時效持久度 (10%)</dt>
                <dd>${escapeHtml(sb.durability ?? 0)} / 10</dd>
              </div>
            </dl>
            ${
              facts.length
                ? `<div class="core-facts-box">
                    <h4>核心核實事實</h4>
                    <ul class="core-facts-list">
                      ${facts
                        .map(
                          (f) => `<li>
                            ${escapeHtml(f.text)}
                            <span class="core-facts-list__sources">［${escapeHtml((f.confirmed_by || []).join("、"))}］</span>
                          </li>`
                        )
                        .join("")}
                    </ul>
                  </div>`
                : ""
            }
            ${
              perspectives.length
                ? `<div class="source-links-block">
                    <h5>媒體視角對照</h5>
                    <ul class="perspective-list">
                      ${perspectives
                        .map(
                          (p) => `<li class="perspective-item">
                            <div class="perspective-item__header">
                              <span class="perspective-item__media">${escapeHtml(p.media)}</span>
                              <span class="perspective-item__angle">${escapeHtml(p.angle)}</span>
                            </div>
                            <p class="perspective-item__headline">
                              <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.headline)}</a>
                            </p>
                            <p class="perspective-item__focus">${escapeHtml(p.focus || p.excerpt || "")}</p>
                          </li>`
                        )
                        .join("")}
                    </ul>
                  </div>`
                : ""
            }
            ${
              story.unverified_notice
                ? `<div class="unverified-callout unverified-callout--warn" role="note">
                    <strong>單一消息源提示：</strong>${escapeHtml(story.unverified_notice)}
                  </div>`
                : ""
            }
            <div class="source-links-block">
              <h5>原始報導連結</h5>
              <ul class="source-links-list">
                ${sources
                  .map(
                    (s) => `<li>
                      <span><strong>${escapeHtml(s.media)}</strong>：${escapeHtml(s.headline)}</span>
                      <a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">閱讀原文</a>
                    </li>`
                  )
                  .join("")}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>`;
  }

  function renderLeadStory(story, idx) {
    const facts = Array.isArray(story.core_facts) ? story.core_facts : [];
    const perspectives = Array.isArray(story.media_perspectives) ? story.media_perspectives : [];
    const isOpen = state.expandedIds.has(story.id);
    const sectionLabel = story.section === "deep" ? "深度專題" : "商業與科技";

    return `<article class="lead-story" data-story-id="${escapeHtml(story.id)}">
      <div class="lead-story__primary">
        <h3 class="lead-story__headline">
          <a href="${escapeHtml(story.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(story.title)}</a>
        </h3>
        <div class="story-meta">
          <span class="story-meta__item story-meta__score">重要性 ${escapeHtml(story.score)}</span>
          <span class="story-meta__item">${escapeHtml(story.mediaCount)} 家報導</span>
          <span class="story-meta__item">${escapeHtml(story.source)}</span>
          <span class="story-meta__item">${escapeHtml(sectionLabel)}</span>
          <time class="story-meta__item" datetime="${escapeHtml(story.publishedAt || "")}">${escapeHtml(formatTime(story.publishedAt))}</time>
        </div>
        ${renderLeadMedia(story)}
        <p class="lead-story__summary">${escapeHtml(story.summary)}</p>
        <div class="core-facts-box">
          <h4>關鍵事實</h4>
          <ul class="core-facts-list">
            ${facts
              .map(
                (f) => `<li>
                  ${escapeHtml(f.text)}
                  <span class="core-facts-list__sources">［${escapeHtml((f.confirmed_by || []).join("、"))}］</span>
                </li>`
              )
              .join("")}
          </ul>
        </div>
        ${renderFactcheckDrawer(story, isOpen)}
      </div>
      <aside class="perspective-panel" aria-label="頭條 ${idx + 1} 媒體視角對照">
        <div>
          <div class="perspective-panel__head">
            <h4>媒體視角對照</h4>
            <p class="perspective-panel__sub">對比 ${escapeHtml(perspectives.length)} 家媒體報導重點</p>
          </div>
          <ul class="perspective-list">
            ${perspectives
              .map(
                (p) => `<li class="perspective-item">
                  <div class="perspective-item__header">
                    <span class="perspective-item__media">${escapeHtml(p.media)}</span>
                    <span class="perspective-item__angle">${escapeHtml(p.angle)}</span>
                  </div>
                  <p class="perspective-item__headline">
                    <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.headline)}</a>
                  </p>
                  <p class="perspective-item__focus">${escapeHtml(p.focus || p.excerpt || "")}</p>
                </li>`
              )
              .join("")}
          </ul>
        </div>
        ${
          story.unverified_notice
            ? `<div class="unverified-callout unverified-callout--warn" role="note">
                <strong>單源提示：</strong>${escapeHtml(story.unverified_notice)}
              </div>`
            : `<div class="unverified-callout" role="note">
                <strong>多源核實：</strong>核心數據已經具名媒體或公開資料交叉確認。
              </div>`
        }
      </aside>
    </article>`;
  }

  function renderSecondaryCard(story, isDeep) {
    const isOpen = state.expandedIds.has(story.id);
    const hasImg = Boolean(story.imageUrl);
    const cardClass = isDeep ? "story-card story-card--deep" : "story-card";

    const bodyHtml = hasImg
      ? `<div class="story-card__body-split">
          <p class="story-card__summary">${escapeHtml(story.summary)}</p>
          <figure class="story-card__thumb">
            <img src="${escapeHtml(story.imageUrl)}" alt="${escapeHtml(story.title)}" loading="lazy" decoding="async" data-fallback-thumb="${escapeHtml(story.id)}" />
          </figure>
        </div>`
      : `<p class="story-card__summary">${escapeHtml(story.summary)}</p>`;

    return `<article class="${cardClass}" data-story-id="${escapeHtml(story.id)}">
      <h3 class="story-card__headline">
        <a href="${escapeHtml(story.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(story.title)}</a>
      </h3>
      <div class="story-meta">
        <span class="story-meta__item story-meta__score">重要性 ${escapeHtml(story.score)}</span>
        <span class="story-meta__item">${escapeHtml(story.mediaCount)} 家報導</span>
        <span class="story-meta__item">${escapeHtml(story.source)}</span>
        <time class="story-meta__item" datetime="${escapeHtml(story.publishedAt || "")}">${escapeHtml(formatTime(story.publishedAt))}</time>
      </div>
      ${bodyHtml}
      ${
        story.unverified_notice
          ? `<div class="unverified-callout unverified-callout--warn" role="note">
              <strong>單源提示：</strong>${escapeHtml(story.unverified_notice)}
            </div>`
          : ""
      }
      ${renderFactcheckDrawer(story, isOpen)}
    </article>`;
  }

  function filterStories(stories, sectionOnly) {
    const q = state.query.trim().toLowerCase();
    return stories.filter((s) => {
      if (sectionOnly && s.section !== sectionOnly) return false;
      if (!q) return true;
      const hay = [
        s.title,
        s.summary,
        s.source,
        ...(s.core_facts || []).map((f) => f.text),
        ...(s.media_perspectives || []).map((p) => `${p.media} ${p.headline} ${p.focus}`),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }

  function filterMarketItems(items) {
    const q = state.query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => {
      const hay = `${it.label || ""} ${it.symbol || ""} ${it.light || ""} ${it.market || ""} ${it.categoryLabel || ""}`.toLowerCase();
      return hay.includes(q);
    });
  }

  function buildTradingViewHeatmapUrl(dataSource, theme) {
    const config = {
      exchanges: [],
      dataSource: dataSource,
      grouping: "sector",
      blockSize: "market_cap_basic",
      blockColor: "change",
      locale: "zh_TW",
      symbolUrl: "",
      colorTheme: theme === "dark" ? "dark" : "light",
      hasTopBar: false,
      isDataSetEnabled: false,
      isZoomEnabled: true,
      hasSymbolTooltip: true,
      isMonoSize: false,
      width: "100%",
      height: "100%",
    };
    return `https://www.tradingview-widget.com/embed-widget/stock-heatmap/?locale=zh_TW#${encodeURIComponent(JSON.stringify(config))}`;
  }

  function syncTradingViewHeatmapTheme(theme) {
    const iframe = document.getElementById("tv-heatmap-iframe");
    if (!iframe) return;
    const ds = iframe.getAttribute("data-tv-source");
    if (!ds) return;
    const nextUrl = buildTradingViewHeatmapUrl(ds, theme);
    if (iframe.getAttribute("src") !== nextUrl) {
      iframe.setAttribute("src", nextUrl);
    }
  }

  function classifyHeatBucket(pct) {
    const v = Number(pct || 0);
    if (v >= 3.0) return "up-strong";
    if (v >= 1.0) return "up-mid";
    if (v > 0.05) return "up-soft";
    if (v <= -3.0) return "down-strong";
    if (v <= -1.0) return "down-mid";
    if (v < -0.05) return "down-soft";
    return "flat";
  }

  function buildTradingViewSymbolUrl(item) {
    const sym = String(item.symbol || "");
    if (item.market === "tw") {
      if (sym === "^TWII") return "https://tw.tradingview.com/symbols/TWSE-TAIEX/";
      if (sym === "^TWOII") return "https://tw.tradingview.com/symbols/TPEX-TPEX/";
      const code = sym.replace(/\.TWO?$/i, "");
      return `https://tw.tradingview.com/symbols/TWSE-${encodeURIComponent(code)}/`;
    }
    const cleanUs = sym.replace("-", ".");
    return `https://tw.tradingview.com/symbols/${encodeURIComponent(cleanUs)}/`;
  }

  function renderCustomWatchlistHeatmap(groupData, convention) {
    if (!groupData || !Array.isArray(groupData.items)) {
      return `<p class="heatmap-caption">目前尚無自選清單行情資料。</p>`;
    }
    const cats = Array.isArray(groupData.categories) && groupData.categories.length
      ? groupData.categories.filter((c) => c.key !== "tw_index" && c.key !== "us_index")
      : [{ key: "all", label: convention === "tw" ? "台股自選清單" : "美股自選清單", items: groupData.items.filter((x) => x.group !== "index") }];

    const blocks = cats
      .map((cat) => {
        const items = filterMarketItems(cat.items || []);
        if (items.length === 0) return "";
        const tiles = items
          .map((it) => {
            const pct = Number(it.changePct || 0);
            const sign = pct > 0 ? "+" : "";
            const bucket = classifyHeatBucket(pct);
            const code = String(it.symbol || "").replace(/\.TW$/i, "");
            const valStr = formatNumber(it.value, typeof it.digits === "number" ? it.digits : 2);
            return `<a class="heat-tile" data-heat="${bucket}" href="${escapeHtml(buildTradingViewSymbolUrl(it))}" target="_blank" rel="noopener noreferrer" title="在 TradingView 查看 ${escapeHtml(it.label)} (${escapeHtml(code)})">
              <div class="heat-tile__top">
                <span class="heat-tile__name">${escapeHtml(it.label)}</span>
                <span class="heat-tile__sym">${escapeHtml(code)}</span>
              </div>
              <div class="heat-tile__pct">${sign}${pct.toFixed(2)}%</div>
              <div class="heat-tile__price">${escapeHtml(valStr)}${it.unit ? ` ${escapeHtml(it.unit)}` : ""}</div>
            </a>`;
          })
          .join("");
        return `<div class="custom-heatmap-group">
          <h3>${escapeHtml(cat.label)}（${items.length} 檔）</h3>
          <div class="custom-heatmap-grid">${tiles}</div>
        </div>`;
      })
      .filter(Boolean)
      .join("");

    const note =
      convention === "tw"
        ? "自選台股熱圖採台股慣例（漲紅跌綠），點擊任一方塊可直接開啟 TradingView 個股技術線圖。"
        : "自選美股熱圖採美股慣例（漲綠跌紅），點擊任一方塊可直接開啟 TradingView 個股技術線圖。";

    return `<div class="custom-heatmap-groups" data-market-convention="${convention}">
      ${blocks || `<p class="heatmap-caption">無符合檢索條件之自選標的。</p>`}
      <p class="heatmap-caption">${note}</p>
    </div>`;
  }

  function renderAllMarketsTab(payload) {
    const macroSec = document.getElementById("macro-section");
    const macroGrid = document.getElementById("macro-grid");
    const allMktsSec = document.getElementById("all-markets-section");
    const emptyState = document.getElementById("empty-state");
    if (!allMktsSec) return;

    const macroItems =
      payload?.macro_indicators ||
      payload?.macro?.macro_indicators ||
      payload?.macro?.items ||
      [];
    const edMap =
      payload.edition_markets ||
      payload.macro?.edition_markets ||
      state.editionMarketsCache ||
      {};
    if (edMap && (edMap.morning || edMap.evening)) {
      state.editionMarketsCache = { ...state.editionMarketsCache, ...edMap };
    }

    const twData = edMap.evening || state.editionMarketsCache.evening;
    const usData = edMap.morning || state.editionMarketsCache.morning;
    const twTotal = (twData?.items || []).length;
    const usTotal = (usData?.items || []).length;
    const macroTotal = Array.isArray(macroItems) ? macroItems.length : 0;
    const grandTotal = macroTotal + twTotal + usTotal;

    const showMacro = state.marketScope === "all" || state.marketScope === "macro";
    const showTw = state.marketScope === "all" || state.marketScope === "tw";
    const showUs = state.marketScope === "all" || state.marketScope === "us";

    const filteredMacro = showMacro ? filterMarketItems(Array.isArray(macroItems) ? macroItems : []) : [];
    if (macroSec && macroGrid) {
      if (showMacro && filteredMacro.length > 0) {
        macroSec.hidden = false;
        macroGrid.innerHTML = filteredMacro.map((item) => renderMarketCell(item, "macro-cell")).join("");
      } else {
        macroSec.hidden = true;
      }
    }

    const scopeToolbarHtml = `<div class="markets-hub-toolbar">
      <div class="markets-scope-tabs" role="group" aria-label="篩選市場區域">
        <button type="button" class="archive-sec-btn" data-market-scope="all" aria-pressed="${state.marketScope === "all" ? "true" : "false"}">全部市場 (${grandTotal})</button>
        <button type="button" class="archive-sec-btn" data-market-scope="tw" aria-pressed="${state.marketScope === "tw" ? "true" : "false"}">台股專區 (${twTotal})</button>
        <button type="button" class="archive-sec-btn" data-market-scope="us" aria-pressed="${state.marketScope === "us" ? "true" : "false"}">美股專區 (${usTotal})</button>
        <button type="button" class="archive-sec-btn" data-market-scope="macro" aria-pressed="${state.marketScope === "macro" ? "true" : "false"}">全球總經 (${macroTotal})</button>
      </div>
      <button type="button" class="utility-btn" data-toggle-heatmap aria-pressed="${state.heatmapCollapsed ? "true" : "false"}">${state.heatmapCollapsed ? "展開股票熱圖" : "收合股票熱圖"}</button>
    </div>`;

    const heatmapSources = [
      { id: "AllUSA", label: "TV 美股全市場" },
      { id: "SPX500", label: "TV S&P 500" },
      { id: "NASDAQ100", label: "TV NASDAQ 100" },
      { id: "AllTW", label: "TV 台股全市場" },
      { id: "TW50", label: "TV 台灣 50" },
      { id: "custom_tw", label: `自選台股 (${Math.max(0, twTotal - 2)})` },
      { id: "custom_us", label: `自選美股 (${Math.max(0, usTotal - 4)})` },
    ];

    const theme = getEffectiveTheme();
    let heatmapBodyHtml = "";
    if (!state.heatmapCollapsed) {
      if (state.heatmapSource === "custom_tw") {
        heatmapBodyHtml = renderCustomWatchlistHeatmap(twData, "tw");
      } else if (state.heatmapSource === "custom_us") {
        heatmapBodyHtml = renderCustomWatchlistHeatmap(usData, "us");
      } else {
        const tvUrl = buildTradingViewHeatmapUrl(state.heatmapSource, theme);
        heatmapBodyHtml = `<div class="heatmap-frame-wrap">
          <iframe id="tv-heatmap-iframe" class="heatmap-iframe" data-tv-source="${escapeHtml(state.heatmapSource)}" src="${escapeHtml(tvUrl)}" title="TradingView 互動式股票熱圖" loading="lazy"></iframe>
        </div>
        <p class="heatmap-caption">資料來源：TradingView 官方即時股票熱圖（依市值面積與當日漲跌幅著色，支援滾輪縮放、產業鑽取與游標懸停提示，並隨深／淺色主題自動切換）。</p>`;
      }
    }

    const heatmapPanelHtml = `<section id="heatmap-section" class="heatmap-panel" aria-labelledby="heatmap-heading">
      <div class="heatmap-header">
        <h2 id="heatmap-heading">TradingView 股票熱圖</h2>
        <div class="heatmap-tabs" role="group" aria-label="切換股票熱圖市場">
          ${heatmapSources
            .map(
              (src) =>
                `<button type="button" class="archive-sec-btn" data-heatmap-source="${escapeHtml(src.id)}" aria-pressed="${state.heatmapSource === src.id ? "true" : "false"}">${escapeHtml(src.label)}</button>`
            )
            .join("")}
        </div>
      </div>
      ${heatmapBodyHtml}
    </section>`;

    const boards = [];
    if (showTw && twData) {
      boards.push({ data: twData, conv: "tw", fallbackTitle: "台股大盤、ETF 與核心產業表現", fallbackDesc: "台股慣例：漲紅跌綠" });
    }
    if (showUs && usData) {
      boards.push({ data: usData, conv: "us", fallbackTitle: "美股四大指數、科技巨頭與金融龍頭表現", fallbackDesc: "美股慣例：+ 漲綠 / - 跌紅" });
    }

    let totalMarketHits = filteredMacro.length;
    const boardBlocks = [];

    for (const b of boards) {
      const groupData = b.data;
      if (!groupData || !Array.isArray(groupData.items) || groupData.items.length === 0) continue;
      const cats = Array.isArray(groupData.categories) && groupData.categories.length
        ? groupData.categories
        : [
            { key: "indices", label: "主要指數", items: groupData.indices || groupData.items.filter((x) => x.group === "index") },
            { key: "stocks", label: "重點標的", items: groupData.stocks || groupData.items.filter((x) => x.group !== "index") },
          ];

      const catBlocks = [];
      for (const cat of cats) {
        const items = filterMarketItems(cat.items || []);
        if (items.length === 0) continue;
        totalMarketHits += items.length;
        const cols = items.length <= 2 ? "2" : items.length === 3 || items.length === 6 ? "3" : "4";
        catBlocks.push(`<div class="market-ledger-group">
          <h3>${escapeHtml(cat.label)}（${items.length}）</h3>
          <div class="market-grid" data-cols="${cols}">
            ${items.map((item) => renderMarketCell(item, "market-cell")).join("")}
          </div>
        </div>`);
      }

      if (catBlocks.length === 0) continue;
      boardBlocks.push(`<section class="macro-section market-focus-section" data-market-convention="${b.conv}">
        <div class="macro-section__head">
          <h2>${escapeHtml(groupData.title || b.fallbackTitle)}</h2>
          <p class="macro-section__note">${escapeHtml(groupData.description || b.fallbackDesc)}</p>
        </div>
        <div class="market-ledger-groups">${catBlocks.join("")}</div>
      </section>`);
    }

    if (totalMarketHits === 0 && state.query.trim()) {
      allMktsSec.hidden = false;
      allMktsSec.innerHTML = scopeToolbarHtml;
      if (emptyState) emptyState.hidden = false;
      return;
    }

    if (emptyState) emptyState.hidden = true;
    allMktsSec.hidden = false;
    allMktsSec.innerHTML = scopeToolbarHtml + (state.marketScope !== "macro" ? heatmapPanelHtml : "") + boardBlocks.join("");
  }

  function updateMasthead(payload) {
    const edKey = state.editionOverride || payload.edition?.key || "morning";
    const ed = {
      key: edKey,
      label: edKey === "morning" ? "美股早盤版" : "台股盤後版",
    };

    const edNode = document.getElementById("masthead-edition");
    const dateNode = document.getElementById("masthead-date");
    const statsNode = document.getElementById("masthead-stats");
    const archCountNode = document.getElementById("archive-days-count");
    if (edNode) edNode.textContent = ed.label;
    document.title = `Kyle’s News｜現代商業與深度時事新聞（${ed.label}）`;
    if (dateNode) {
      const compactUpdated = formatCompactUpdated(payload.date || "", payload.updatedAt || "");
      dateNode.textContent = `${payload.date || ""} ${payload.weekday || ""}${compactUpdated ? ` · ${compactUpdated}` : ""}`;
    }
    updateFreshnessLabel();
    if (statsNode && payload.stats) {
      statsNode.textContent = `本期收錄 ${payload.stats.passed} 則報導（>=${payload.threshold || 80} 分）｜ 即時掃描 ${payload.stats.articlesAnalysed} 篇來源文章`;
    }
    const totalDays = state.archive?.totalDays || payload.archiveMeta?.totalDays || 0;
    if (archCountNode && totalDays > 0) {
      archCountNode.textContent = `(${totalDays} 天)`;
    }

    document.querySelectorAll("[data-edition-switch]").forEach((btn) => {
      const k = btn.getAttribute("data-edition-switch");
      btn.setAttribute("aria-pressed", k === ed.key ? "true" : "false");
    });

    const stories = Array.isArray(payload.stories) ? payload.stories : [];
    const macroItems = payload.macro_indicators || payload.macro?.items || [];
    const edMap = payload.edition_markets || payload.macro?.edition_markets || state.editionMarketsCache || {};
    const twCnt = (edMap.evening?.items || []).length;
    const usCnt = (edMap.morning?.items || []).length;
    const mktCount = macroItems.length + (twCnt && usCnt ? twCnt + usCnt : (payload.market_focus || []).length);

    const counts = {
      all: stories.length,
      markets: mktCount,
      business_tech: stories.filter((s) => s.section === "business_tech").length,
      deep: stories.filter((s) => s.section === "deep").length,
    };

    document.querySelectorAll("[data-tab]").forEach((btn) => {
      const t = btn.getAttribute("data-tab");
      btn.setAttribute("aria-pressed", t === state.tab ? "true" : "false");
      const badge = btn.querySelector(".filter-btn__count");
      if (badge && Object.prototype.hasOwnProperty.call(counts, t)) {
        badge.textContent = `(${counts[t]})`;
      }
    });
  }

  function renderColophon(payload) {
    const list = document.getElementById("source-status-list");
    if (!list || !Array.isArray(payload.sourcesStatus)) return;
    list.innerHTML = payload.sourcesStatus
      .map((s) => {
        const statusLabel = s.ok ? `${s.count} 篇` : "備援快取";
        return `<li class="source-status-item">${escapeHtml(s.name)}（${escapeHtml(s.section || s.group)}）：${escapeHtml(statusLabel)}</li>`;
      })
      .join("");
  }

  function syncTabVisibility() {
    const tab = state.tab;
    const allIds = [
      "macro-section",
      "market-focus-section",
      "all-markets-section",
      "yutinghao-section",
      "lead-section",
      "secondary-section",
      "pure-grid-section",
      "archive-section",
      "empty-state",
      "error-state",
    ];

    allIds.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.hidden = true;
    });

    const marketsBtn = document.getElementById("toggle-markets-btn");
    if (marketsBtn) {
      marketsBtn.hidden = tab !== "all";
      marketsBtn.setAttribute("aria-pressed", state.marketsCollapsed ? "true" : "false");
      marketsBtn.textContent = state.marketsCollapsed ? "展開行情" : "收合行情";
    }

    const searchInput = document.getElementById("news-search");
    if (searchInput) {
      const placeholders = {
        all: "搜尋新聞（按 / 快捷檢索）…",
        markets: "篩選指數、股票名稱或代號（如 2330、NVDA、VIX）…",
        business_tech: "搜尋商業與科技供應鏈報導…",
        deep: "搜尋深度專題與公共議題…",
        archive: "搜尋歷日新聞標題、大綱或來源…",
      };
      searchInput.placeholder = placeholders[tab] || placeholders.all;
    }

    if (tab === "archive") {
      const archSec = document.getElementById("archive-section");
      if (archSec) archSec.hidden = false;
    }
  }

  function populateArchiveMonths() {
    const select = document.getElementById("archive-month-filter");
    const days = Array.isArray(state.archive?.days) ? state.archive.days : [];
    if (!select) return;
    const months = Array.from(
      new Set(days.map((d) => String(d.date || "").slice(0, 7)).filter((m) => /^\d{4}-\d{2}$/.test(m)))
    ).sort((a, b) => (a < b ? 1 : -1));

    const options = ['<option value="all">全部月份</option>'].concat(
      months.map((m) => {
        const [yy, mm] = m.split("-");
        return `<option value="${escapeHtml(m)}">${escapeHtml(yy)} 年 ${escapeHtml(mm)} 月</option>`;
      })
    );
    select.innerHTML = options.join("");
    if (state.archiveMonth !== "all" && !months.includes(state.archiveMonth)) {
      state.archiveMonth = "all";
    }
    select.value = state.archiveMonth;
  }

  function renderArchive() {
    const container = document.getElementById("archive-container");
    const statsEl = document.getElementById("archive-stats");
    const expandBtn = document.getElementById("archive-expand-btn");
    if (!container) return;

    document.querySelectorAll("[data-archive-section]").forEach((btn) => {
      const sec = btn.getAttribute("data-archive-section");
      btn.setAttribute("aria-pressed", sec === state.archiveSection ? "true" : "false");
    });

    if (expandBtn) {
      expandBtn.textContent = state.archiveExpandAll ? "收合較早日期" : "展開全部日期";
    }

    if (state.archiveLoading) {
      if (statsEl) statsEl.textContent = "正在載入歷史新聞歸檔…";
      container.innerHTML = `<div class="archive-skeleton" aria-busy="true" aria-label="載入歷史新聞中">
        <div class="archive-skeleton__row"></div>
        <div class="archive-skeleton__row"></div>
        <div class="archive-skeleton__row"></div>
        <div class="archive-skeleton__row"></div>
      </div>`;
      return;
    }

    if (state.archiveError) {
      if (statsEl) statsEl.textContent = "歷史歸檔載入失敗";
      container.innerHTML = `<div class="state-banner">
        <h3>無法讀取歷日新聞歸檔</h3>
        <p>${escapeHtml(state.archiveError)}</p>
        <button type="button" class="yutinghao-btn" data-retry-archive>重新載入歷史歸檔</button>
      </div>`;
      return;
    }

    const allDays = Array.isArray(state.archive?.days) ? state.archive.days : [];
    const q = state.query.trim().toLowerCase();
    const filteredDays = [];
    let matchedItems = 0;

    for (const day of allDays) {
      const dateStr = String(day.date || "");
      if (state.archiveMonth !== "all" && !dateStr.startsWith(state.archiveMonth)) {
        continue;
      }
      const items = (Array.isArray(day.items) ? day.items : []).filter((it) => {
        if (state.archiveSection !== "all" && it.section !== state.archiveSection) {
          return false;
        }
        if (!q) return true;
        const hay = `${it.title || ""} ${it.outline || ""} ${it.source || ""} ${dateStr}`.toLowerCase();
        return hay.includes(q);
      });
      if (items.length > 0) {
        filteredDays.push({ ...day, items });
        matchedItems += items.length;
      }
    }

    if (statsEl) {
      if (q || state.archiveMonth !== "all" || state.archiveSection !== "all") {
        statsEl.textContent = `篩選結果：共 ${filteredDays.length} 天、${matchedItems} 則新聞（歸檔總計 ${allDays.length} 天）`;
      } else {
        statsEl.textContent = `永久歸檔累計 ${allDays.length} 天、${matchedItems} 則重點新聞`;
      }
    }

    if (filteredDays.length === 0) {
      container.innerHTML = `<div class="state-banner">
        <h3>找不到符合條件的歷史新聞</h3>
        <p>目前搜尋字詞或月份篩選條件下沒有相符紀錄，請清除篩選以瀏覽完整歷史列表。</p>
        <button type="button" class="yutinghao-btn" data-reset-archive>清除歷史篩選</button>
      </div>`;
      return;
    }

    const shouldOpenAll = Boolean(q) || state.archiveMonth !== "all" || state.archiveExpandAll;
    container.innerHTML = filteredDays
      .map((day, idx) => {
        const isOpen = shouldOpenAll || idx < 10;
        const itemsHtml = day.items
          .map((it) => {
            const secLabel = it.section === "deep" ? "深度專題" : "商業與科技";
            return `<li class="archive-item">
              <div class="archive-item__head">
                <h4 class="archive-item__title">
                  <a href="${escapeHtml(it.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(it.title)}</a>
                </h4>
                <div class="archive-item__meta">
                  <span>${escapeHtml(it.source || "")}</span>
                  <span aria-hidden="true">·</span>
                  <span class="archive-item__section">${escapeHtml(secLabel)}</span>
                </div>
              </div>
              <p class="archive-item__outline">${escapeHtml(it.outline || "")}</p>
            </li>`;
          })
          .join("");
        return `<details class="archive-day"${isOpen ? " open" : ""}>
          <summary class="archive-day__summary">
            <h3 class="archive-day__title">${escapeHtml(day.date)} ${escapeHtml(day.weekday || "")}</h3>
            <div class="archive-day__meta">
              <span>共 ${day.items.length} 則</span>
              <span class="archive-day__toggle" aria-hidden="true"></span>
            </div>
          </summary>
          <ul class="archive-list">${itemsHtml}</ul>
        </details>`;
      })
      .join("");
  }

  async function loadArchiveData(forceRefresh) {
    if (state.archiveLoading) return;
    if (state.archive && !forceRefresh) {
      renderArchive();
      return;
    }
    state.archiveLoading = true;
    state.archiveError = "";
    renderArchive();

    try {
      const url = forceRefresh ? `./news_archive.json?t=${Date.now()}` : "./news_archive.json";
      const resp = await fetch(url, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      state.archive = data;
      state.archiveLoading = false;
      populateArchiveMonths();
      if (state.payload) updateMasthead(state.payload);
      renderArchive();
    } catch (err) {
      state.archiveLoading = false;
      state.archiveError = `無法讀取 ./news_archive.json（${err.message || "連線異常"}）。請稍後再試。`;
      renderArchive();
    }
  }

  function setTab(targetTab) {
    const valid = ["all", "markets", "business_tech", "deep", "archive"];
    state.tab = valid.includes(targetTab) ? targetTab : "all";
    syncUrlState();
    renderAll();
    if (state.tab === "archive" && !state.archive && !state.archiveLoading) {
      loadArchiveData(false);
    }
  }

  function renderAll() {
    const payload = state.payload;
    if (!payload) {
      syncTabVisibility();
      if (state.tab === "archive") renderArchive();
      return;
    }

    const activeEditionKey = state.editionOverride || payload.edition?.key || "morning";
    updateMasthead(payload);
    syncTabVisibility();
    renderColophon(payload);

    if (state.tab === "archive") {
      renderArchive();
      return;
    }

    if (state.tab === "markets") {
      renderAllMarketsTab(payload);
      return;
    }

    const allStories = Array.isArray(payload.stories) ? payload.stories : [];
    const leadSection = document.getElementById("lead-section");
    const leadHeading = document.getElementById("lead-heading");
    const leadContainer = document.getElementById("lead-stories-container");
    const secondarySection = document.getElementById("secondary-section");
    const bizContainer = document.getElementById("biz-stories-container");
    const deepContainer = document.getElementById("deep-stories-container");
    const pureSection = document.getElementById("pure-grid-section");
    const pureHeading = document.getElementById("pure-grid-heading");
    const pureDesc = document.getElementById("pure-grid-desc");
    const pureContainer = document.getElementById("pure-grid-container");
    const emptyState = document.getElementById("empty-state");

    // 純商業與科技新聞分頁（不含任何數據列、財經皓角與深度專題）
    if (state.tab === "business_tech") {
      const filtered = filterStories(allStories, "business_tech");
      if (filtered.length === 0) {
        if (emptyState) emptyState.hidden = false;
        return;
      }
      const leads = filtered.slice(0, 2);
      const rest = filtered.slice(2);
      if (leadSection && leadContainer) {
        leadSection.hidden = false;
        if (leadHeading) leadHeading.textContent = "商業與科技焦點頭條";
        leadContainer.innerHTML = leads.map((s, i) => renderLeadStory(s, i)).join("");
      }
      if (rest.length > 0 && pureSection && pureContainer) {
        pureSection.hidden = false;
        if (pureHeading) pureHeading.textContent = "商業與科技供應鏈報導";
        if (pureDesc) pureDesc.textContent = "財報動態、資本支出、算力基建與總經定價";
        pureContainer.innerHTML = rest.map((s) => renderSecondaryCard(s, false)).join("");
      }
      bindImageFallbacks();
      return;
    }

    // 純深度專題分頁（不含任何數據列、財經皓角與商業新聞）
    if (state.tab === "deep") {
      const filtered = filterStories(allStories, "deep");
      if (filtered.length === 0) {
        if (emptyState) emptyState.hidden = false;
        return;
      }
      if (pureSection && pureContainer) {
        pureSection.hidden = false;
        if (pureHeading) pureHeading.textContent = "深度專題與公共議題";
        if (pureDesc) pureDesc.textContent = "產業結構轉型、能源政策、地緣政經與深度調查報導";
        pureContainer.innerHTML = filtered.map((s) => renderSecondaryCard(s, true)).join("");
      }
      bindImageFallbacks();
      return;
    }

    // 全部總覽（完整涵蓋總經與當期股市數據 ＋ 財經皓角 ＋ 新聞與深度專題）
    const macroSec = document.getElementById("macro-section");
    const mktSec = document.getElementById("market-focus-section");
    const ytSec = document.getElementById("yutinghao-section");
    if (macroSec) macroSec.hidden = state.marketsCollapsed;
    renderMacroBar(payload);
    renderMarketFocus(payload, activeEditionKey);
    if (mktSec && state.marketsCollapsed) mktSec.hidden = true;
    if (ytSec) ytSec.hidden = false;
    renderYutinghaoBriefing(payload);

    const filtered = filterStories(allStories, null);
    if (filtered.length === 0) {
      if (emptyState) emptyState.hidden = false;
      return;
    }

    const leads = filtered.slice(0, 2);
    const leadIds = new Set(leads.map((s) => s.id));
    const rest = filtered.filter((s) => !leadIds.has(s.id));

    if (leadSection && leadContainer) {
      leadSection.hidden = false;
      if (leadHeading) leadHeading.textContent = "今日焦點頭條";
      leadContainer.innerHTML = leads.map((s, i) => renderLeadStory(s, i)).join("");
    }

    const bizStories = rest.filter((s) => s.section === "business_tech");
    const deepStories = rest.filter((s) => s.section === "deep");
    const deepForColumn =
      deepStories.length > 0
        ? deepStories
        : filtered.filter((s) => s.section === "deep");

    if (secondarySection) {
      secondarySection.hidden = bizStories.length === 0 && deepForColumn.length === 0;
    }
    if (bizContainer) {
      bizContainer.innerHTML = bizStories.length
        ? bizStories.map((s) => renderSecondaryCard(s, false)).join("")
        : `<div class="state-banner"><h3>商業與科技供應鏈新聞已列於上方雙頭條</h3><p>目前篩選條件下的高分商業與科技報導已於「今日焦點頭條」完整展開。</p></div>`;
    }
    if (deepContainer) {
      deepContainer.innerHTML = deepForColumn.length
        ? deepForColumn.map((s) => renderSecondaryCard(s, true)).join("")
        : `<div class="state-banner"><h3>無符合篩選條件之深度專題</h3><p>請清除檢索字詞以瀏覽本期完整深度專題。</p></div>`;
    }

    bindImageFallbacks();
  }

  function bindImageFallbacks() {
    document.querySelectorAll("img[data-fallback-story]").forEach((img) => {
      img.addEventListener(
        "error",
        () => {
          const sid = img.getAttribute("data-fallback-story");
          const story = (state.payload?.stories || []).find((s) => s.id === sid);
          const fig = img.closest("figure");
          if (fig && story) {
            fig.outerHTML = renderFactLedgerFigure(story);
          }
        },
        { once: true }
      );
    });
    document.querySelectorAll("img[data-fallback-thumb]").forEach((img) => {
      img.addEventListener(
        "error",
        () => {
          const split = img.closest(".story-card__body-split");
          const fig = img.closest("figure");
          if (fig) fig.remove();
          if (split) split.classList.remove("story-card__body-split");
        },
        { once: true }
      );
    });
  }

  function syncUrlState() {
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("view");
      url.searchParams.delete("section");
      if (state.tab && state.tab !== "all") {
        url.searchParams.set("tab", state.tab);
      } else {
        url.searchParams.delete("tab");
      }
      if (state.archiveMonth && state.archiveMonth !== "all") {
        url.searchParams.set("month", state.archiveMonth);
      } else {
        url.searchParams.delete("month");
      }
      if (state.query.trim()) {
        url.searchParams.set("q", state.query.trim());
      } else {
        url.searchParams.delete("q");
      }
      window.history.replaceState({}, "", url.toString());
    } catch (_err) {
      // file:// 環境下忽略 history API 限制
    }
  }

  function readUrlState() {
    try {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get("tab");
      if (tabParam && ["all", "markets", "business_tech", "deep", "archive"].includes(tabParam)) {
        state.tab = tabParam;
      } else if (params.get("view") === "archive") {
        state.tab = "archive";
      } else {
        const sec = params.get("section");
        if (sec && ["markets", "business_tech", "deep"].includes(sec)) {
          state.tab = sec;
        }
      }
      const m = params.get("month");
      if (m && /^\d{4}-\d{2}$/.test(m)) {
        state.archiveMonth = m;
      }
      const q = params.get("q");
      if (q) {
        state.query = q;
        const input = document.getElementById("news-search");
        if (input) input.value = q;
      }
    } catch (_err) {
      // ignore
    }
  }

  async function refreshLatestNews() {
    const btn = document.getElementById("refresh-news-btn");
    if (btn) {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.textContent = "檢查中…";
    }
    try {
      const targetFile =
        state.editionOverride === "morning"
          ? "./daily_news_morning.json"
          : state.editionOverride === "evening"
          ? "./daily_news_evening.json"
          : "./daily_news.json";
      const resp = await fetch(`${targetFile}?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const fresh = await resp.json();
      state.payload = fresh;
      state.lastCheckedAt = Date.now();
      if (state.tab === "archive" || state.archive) {
        await loadArchiveData(true);
      }
      renderAll();
      if (btn) {
        btn.textContent = "✓ 已最新";
        setTimeout(() => {
          btn.textContent = "↻ 更新";
          btn.disabled = false;
        }, 1600);
      }
    } catch (_err) {
      if (btn) {
        btn.textContent = "↻ 重試";
        btn.disabled = false;
      }
    }
  }

  function bindEvents() {
    document.addEventListener("click", (ev) => {
      const themeBtn = ev.target.closest("[data-theme-toggle]");
      if (themeBtn) {
        const nextTheme = getEffectiveTheme() === "dark" ? "light" : "dark";
        applyTheme(nextTheme, true);
        return;
      }

      const marketsBtn = ev.target.closest("[data-toggle-markets]");
      if (marketsBtn) {
        state.marketsCollapsed = !state.marketsCollapsed;
        try {
          localStorage.setItem(MARKETS_STORAGE_KEY, state.marketsCollapsed ? "1" : "0");
        } catch (_err) {
          // ignore
        }
        renderAll();
        return;
      }

      const backTopBtn = ev.target.closest("[data-back-to-top]");
      if (backTopBtn) {
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      const refreshBtn = ev.target.closest("[data-refresh-news]");
      if (refreshBtn) {
        refreshLatestNews();
        return;
      }

      const tabBtn = ev.target.closest("[data-tab]");
      if (tabBtn) {
        setTab(tabBtn.getAttribute("data-tab") || "all");
        return;
      }

      const openMarketsBtn = ev.target.closest("[data-open-markets-tab]");
      if (openMarketsBtn) {
        setTab("markets");
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      const scopeBtn = ev.target.closest("[data-market-scope]");
      if (scopeBtn) {
        const nextScope = scopeBtn.getAttribute("data-market-scope") || "all";
        state.marketScope = nextScope;
        if (nextScope === "tw" && ["AllUSA", "SPX500", "NASDAQ100", "custom_us"].includes(state.heatmapSource)) {
          state.heatmapSource = "AllTW";
        } else if (nextScope === "us" && ["AllTW", "TW50", "custom_tw"].includes(state.heatmapSource)) {
          state.heatmapSource = "AllUSA";
        }
        renderAllMarketsTab(state.payload);
        return;
      }

      const heatmapBtn = ev.target.closest("[data-heatmap-source]");
      if (heatmapBtn) {
        state.heatmapSource = heatmapBtn.getAttribute("data-heatmap-source") || "AllUSA";
        state.heatmapCollapsed = false;
        renderAllMarketsTab(state.payload);
        return;
      }

      const toggleHeatmapBtn = ev.target.closest("[data-toggle-heatmap]");
      if (toggleHeatmapBtn) {
        state.heatmapCollapsed = !state.heatmapCollapsed;
        renderAllMarketsTab(state.payload);
        return;
      }

      const archSecBtn = ev.target.closest("[data-archive-section]");
      if (archSecBtn) {
        state.archiveSection = archSecBtn.getAttribute("data-archive-section") || "all";
        renderArchive();
        return;
      }

      const archExpandBtn = ev.target.closest("[data-archive-expand-all]");
      if (archExpandBtn) {
        state.archiveExpandAll = !state.archiveExpandAll;
        renderArchive();
        return;
      }

      const retryArchBtn = ev.target.closest("[data-retry-archive]");
      if (retryArchBtn) {
        loadArchiveData(true);
        return;
      }

      const resetArchBtn = ev.target.closest("[data-reset-archive]");
      if (resetArchBtn) {
        state.archiveMonth = "all";
        state.archiveSection = "all";
        state.query = "";
        const input = document.getElementById("news-search");
        if (input) input.value = "";
        const sel = document.getElementById("archive-month-filter");
        if (sel) sel.value = "all";
        syncUrlState();
        renderArchive();
        return;
      }

      const toggleBtn = ev.target.closest("[data-toggle-story]");
      if (toggleBtn) {
        const sid = toggleBtn.getAttribute("data-toggle-story");
        const drawer = document.getElementById(`drawer-${sid}`);
        const label = toggleBtn.querySelector("[data-toggle-label]");
        const willOpen = !state.expandedIds.has(sid);
        if (willOpen) {
          state.expandedIds.add(sid);
        } else {
          state.expandedIds.delete(sid);
        }
        toggleBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
        if (drawer) drawer.setAttribute("data-open", willOpen ? "true" : "false");
        if (label) label.textContent = willOpen ? "收合" : "展開";
        return;
      }

      const editionBtn = ev.target.closest("[data-edition-switch]");
      if (editionBtn) {
        const targetEd = editionBtn.getAttribute("data-edition-switch");
        if (state.tab === "archive") {
          state.tab = "all";
        }
        syncUrlState();
        loadEdition(targetEd);
        return;
      }

      const resetBtn = ev.target.closest("[data-reset-filters]");
      if (resetBtn) {
        state.query = "";
        const input = document.getElementById("news-search");
        if (input) input.value = "";
        syncUrlState();
        renderAll();
      }
    });

    const searchInput = document.getElementById("news-search");
    if (searchInput) {
      searchInput.addEventListener("input", (ev) => {
        state.query = ev.target.value || "";
        syncUrlState();
        if (state.tab === "archive") {
          renderArchive();
        } else {
          renderAll();
        }
      });
    }

    const monthSelect = document.getElementById("archive-month-filter");
    if (monthSelect) {
      monthSelect.addEventListener("change", (ev) => {
        state.archiveMonth = ev.target.value || "all";
        syncUrlState();
        renderArchive();
      });
    }

    if (window.matchMedia) {
      const mql = window.matchMedia("(prefers-color-scheme: dark)");
      const onSystemThemeChange = (e) => {
        if (!getStoredTheme()) {
          applyTheme(e.matches ? "dark" : "light", false);
        }
      };
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", onSystemThemeChange);
      }
    }

    document.addEventListener("keydown", (ev) => {
      const input = document.getElementById("news-search");
      if (!input) return;
      const tag = (document.activeElement?.tagName || "").toLowerCase();
      const inField = tag === "input" || tag === "textarea" || tag === "select";
      if (ev.key === "/" && !inField && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        ev.preventDefault();
        input.focus();
        input.select();
      } else if (ev.key === "Escape" && document.activeElement === input) {
        if (input.value) {
          input.value = "";
          state.query = "";
          syncUrlState();
          if (state.tab === "archive") {
            renderArchive();
          } else {
            renderAll();
          }
        }
        input.blur();
      }
    });

    const backTopBtn = document.getElementById("back-to-top-btn");
    if (backTopBtn) {
      const syncBackTop = () => {
        backTopBtn.hidden = window.scrollY <= 480;
      };
      window.addEventListener("scroll", syncBackTop, { passive: true });
      syncBackTop();
    }

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        updateFreshnessLabel();
        if (Date.now() - state.lastCheckedAt > 5 * 60 * 1000) {
          refreshLatestNews();
        }
      }
    });

    setInterval(updateFreshnessLabel, 60 * 1000);
  }

  async function loadEdition(key) {
    const filename = key === "evening" ? "./daily_news_evening.json" : "./daily_news_morning.json";
    try {
      const resp = await fetch(`${filename}?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const fresh = await resp.json();
      state.payload = fresh;
      state.editionOverride = key;
      renderAll();
    } catch (err) {
      console.warn(`無法載入 ${filename}，嘗試讀取 ./daily_news.json:`, err);
      try {
        const resp = await fetch(`./daily_news.json?t=${Date.now()}`, { cache: "no-store" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const fresh = await resp.json();
        state.payload = fresh;
        state.editionOverride = key;
        renderAll();
      } catch (fallbackErr) {
        console.warn("改以本機快取資料切換版號與市場焦點:", fallbackErr);
        if (state.payload) {
          state.editionOverride = key;
          renderAll();
        }
      }
    }
  }

  async function loadNewsData() {
    const embedded = document.getElementById("initial-news-data");
    if (embedded && embedded.textContent.trim()) {
      try {
        state.payload = JSON.parse(embedded.textContent);
        renderAll();
      } catch (_err) {
        // continue to fetch
      }
    }

    if (state.tab === "archive") {
      loadArchiveData(false);
    }

    try {
      const resp = await fetch(`./daily_news.json?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const fresh = await resp.json();
      state.payload = fresh;
      state.lastCheckedAt = Date.now();
      renderAll();
    } catch (err) {
      if (!state.payload && state.tab !== "archive") {
        const errBox = document.getElementById("error-state");
        if (errBox) {
          errBox.hidden = false;
          const msg = errBox.querySelector("[data-error-msg]");
          if (msg) msg.textContent = `無法讀取 ./daily_news.json（${err.message || "連線異常"}）。請先執行 python3 scripts/fetch_news.py 產出資料檔。`;
        }
      }
    }
  }

  applyTheme(getEffectiveTheme(), false);
  readUrlState();
  bindEvents();
  loadNewsData();
})();
