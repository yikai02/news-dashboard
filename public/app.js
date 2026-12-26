/* 現代商業與深度時事新聞儀表板 — 前端資料綁定與互動控制器 (Vanilla JS) */
(function () {
  "use strict";

  const THEME_STORAGE_KEY = "kyles-news-theme";
  const MARKETS_STORAGE_KEY = "kyles-news-hide-markets";
  const READ_STORAGE_KEY = "kyles-news-read-v1";
  const SAVED_STORAGE_KEY = "kyles-news-saved-v1";
  const CLOUD_REFRESH_API = "https://news-dashboard-cron.yikai02.workers.dev/api/refresh";
  const SCORE_TOOLTIP =
    "綜合重要性評分（滿分 100）：跨媒體共鳴 35%＋實質結構影響 35%＋數據密度 20%＋時效持久 10%，點擊展開四維度評分拆解";

  function loadReadSet() {
    try {
      const raw = JSON.parse(localStorage.getItem(READ_STORAGE_KEY) || "[]");
      return new Set(Array.isArray(raw) ? raw.slice(-250) : []);
    } catch (_err) {
      return new Set();
    }
  }

  function persistReadSet(setObj) {
    try {
      localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(Array.from(setObj).slice(-250)));
    } catch (_err) {
      // ignore
    }
  }

  function loadSavedMap() {
    try {
      const raw = JSON.parse(localStorage.getItem(SAVED_STORAGE_KEY) || "{}");
      return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    } catch (_err) {
      return {};
    }
  }

  function persistSavedMap(mapObj) {
    try {
      localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify(mapObj));
    } catch (_err) {
      // ignore
    }
  }

  const TV_SPECIAL_URLS = {
    "^TWII": "https://tw.tradingview.com/symbols/TWSE-TAIEX/",
    "^TWOII": "https://tw.tradingview.com/symbols/TPEX-TPEX/",
    "^GSPC": "https://tw.tradingview.com/symbols/SP-SPX/",
    "^IXIC": "https://tw.tradingview.com/symbols/NASDAQ-IXIC/",
    "^SOX": "https://tw.tradingview.com/symbols/NASDAQ-SOX/",
    "^DJI": "https://tw.tradingview.com/symbols/DJ-DJI/",
    "^TNX": "https://tw.tradingview.com/symbols/TVC-US10Y/",
    "^UST2Y": "https://tw.tradingview.com/symbols/TVC-US02Y/",
    "^TYX": "https://tw.tradingview.com/symbols/TVC-US30Y/",
    JP10Y: "https://tw.tradingview.com/symbols/TVC-JP10Y/",
    "DX-Y.NYB": "https://tw.tradingview.com/symbols/TVC-DXY/",
    "TWD=X": "https://tw.tradingview.com/symbols/FX_IDC-USDTWD/",
    "JPY=X": "https://tw.tradingview.com/symbols/FX-USDJPY/",
    "EURUSD=X": "https://tw.tradingview.com/symbols/FX-EURUSD/",
    "CL=F": "https://tw.tradingview.com/symbols/NYMEX-CL1!/",
    "BZ=F": "https://tw.tradingview.com/symbols/ICEEUR-BRN1!/",
    "NG=F": "https://tw.tradingview.com/symbols/NYMEX-NG1!/",
    "GC=F": "https://tw.tradingview.com/symbols/COMEX-GC1!/",
    "SI=F": "https://tw.tradingview.com/symbols/COMEX-SI1!/",
    "HG=F": "https://tw.tradingview.com/symbols/COMEX-HG1!/",
    "ZC=F": "https://tw.tradingview.com/symbols/CBOT-ZC1!/",
    "ZS=F": "https://tw.tradingview.com/symbols/CBOT-ZS1!/",
    "^VIX": "https://tw.tradingview.com/symbols/TVC-VIX/",
    "^MOVE": "https://tw.tradingview.com/symbols/TVC-MOVE/",
    "BTC-USD": "https://tw.tradingview.com/symbols/BITSTAMP-BTCUSD/",
    NDC: "https://index.ndc.gov.tw/n/zh_tw",
  };

  function getStoredMarketsCollapsed() {
    try {
      return localStorage.getItem(MARKETS_STORAGE_KEY) === "1";
    } catch (_err) {
      return false;
    }
  }

  function getDefaultFocusMarket() {
    const twHour = (new Date().getUTCHours() + 8) % 24;
    return twHour >= 8 && twHour < 20 ? "evening" : "morning";
  }

  const state = {
    payload: null,
    editionMarketsCache: {},
    tab: "all",
    focusMarket: getDefaultFocusMarket(),
    focusStocksMobileOpen: false,
    marketScope: "all",
    heatmapSource: getDefaultFocusMarket() === "evening" ? "tw_stocks" : "AllUSA",
    heatmapPinned: false,
    heatmapCollapsed: false,
    query: "",
    expandedIds: new Set(),
    expandedPerspectives: new Set(),
    archive: null,
    archiveLoading: false,
    archiveError: "",
    archiveMonth: "all",
    archiveSection: "all",
    archiveExpandAll: false,
    marketsCollapsed: getStoredMarketsCollapsed(),
    savedOnly: false,
    readUrls: loadReadSet(),
    savedStories: loadSavedMap(),
    kbdStoryIndex: -1,
    lastCheckedAt: Date.now(),
    lastQuoteSyncAt: null,
    quoteSyncInFlight: false,
    cloudRefreshPolling: false,
    cloudAutoTriggered: false,
  };

  function getClockInTz(tz) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).formatToParts(new Date());
      const map = {};
      for (const p of parts) map[p.type] = p.value;
      const wd = map.weekday || "";
      const hh = Number(map.hour || 0) % 24;
      const mm = Number(map.minute || 0);
      return { isWeekend: wd === "Sat" || wd === "Sun", mins: hh * 60 + mm };
    } catch (_err) {
      return { isWeekend: true, mins: 0 };
    }
  }

  function renderMarketSessionPills() {
    const el = document.getElementById("market-session-pills");
    if (!el) return;
    const tw = getClockInTz("Asia/Taipei");
    const us = getClockInTz("America/New_York");

    let twStatus = "休市";
    let twState = "closed";
    if (!tw.isWeekend) {
      if (tw.mins >= 9 * 60 && tw.mins <= 13 * 60 + 30) {
        twStatus = "盤中";
        twState = "open";
      } else if (tw.mins > 13 * 60 + 30 && tw.mins <= 14 * 60 + 30) {
        twStatus = "盤後";
        twState = "extended";
      }
    }

    let usStatus = "休市";
    let usState = "closed";
    if (!us.isWeekend) {
      if (us.mins >= 9 * 60 + 30 && us.mins < 16 * 60) {
        usStatus = "開盤";
        usState = "open";
      } else if (us.mins >= 4 * 60 && us.mins < 9 * 60 + 30) {
        usStatus = "盤前";
        usState = "extended";
      } else if (us.mins >= 16 * 60 && us.mins < 20 * 60) {
        usStatus = "盤後";
        usState = "extended";
      }
    }

    el.innerHTML =
      `<span class="session-pill" data-live="${twState}" title="台灣證交所正常交易時段 09:00–13:30 (台北時間)"><span class="session-pill__dot" aria-hidden="true"></span>台股 ${twStatus}</span>` +
      `<span class="session-pill" data-live="${usState}" title="美股正規交易時段 09:30–16:00 (美東時間)"><span class="session-pill__dot" aria-hidden="true"></span>美股 ${usStatus}</span>`;
  }

  function updateSavedFilterButton() {
    const btn = document.getElementById("saved-filter-btn");
    if (!btn) return;
    const count = Object.keys(state.savedStories).length;
    btn.setAttribute("aria-pressed", state.savedOnly ? "true" : "false");
    btn.textContent = count > 0 ? `★ 收藏 (${count})` : "☆ 收藏";
  }

  function getStoryKey(storyOrUrl, fallbackId) {
    if (typeof storyOrUrl === "string") return storyOrUrl || fallbackId || "";
    return storyOrUrl?.url || storyOrUrl?.id || fallbackId || "";
  }

  function isStorySaved(url, id) {
    const k = url || id;
    return Boolean(k && state.savedStories[k]);
  }

  function isStoryRead(url, id) {
    return Boolean((url && state.readUrls.has(url)) || (id && state.readUrls.has(id)));
  }

  function markStoryReadByIdOrUrl(url, id) {
    const k = url || id;
    if (!k) return;
    state.readUrls.add(k);
    persistReadSet(state.readUrls);
    document.querySelectorAll(`[data-story-url="${CSS.escape(k)}"], [data-story-id="${CSS.escape(id || "")}"]`).forEach((el) => {
      el.classList.add("is-read");
    });
  }

  function applySavedAndReadClassesToDom() {
    document.querySelectorAll("article[data-story-id], li[data-archive-url]").forEach((el) => {
      const url = el.getAttribute("data-story-url") || el.getAttribute("data-archive-url") || "";
      const sid = el.getAttribute("data-story-id") || "";
      el.classList.toggle("is-read", isStoryRead(url, sid));
      const bbtn = el.querySelector("[data-bookmark-story], [data-bookmark-archive]");
      if (bbtn) {
        const saved = isStorySaved(url, sid);
        bbtn.setAttribute("aria-pressed", saved ? "true" : "false");
        bbtn.textContent = saved ? "★" : "☆";
        bbtn.setAttribute("title", saved ? "取消收藏" : "收藏此篇報導");
      }
    });
    updateSavedFilterButton();
  }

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
    if (d === 0) {
      const hasFrac = Math.abs(num - Math.round(num)) > 1e-4;
      if (hasFrac) {
        return Math.abs(num) >= 10000
          ? num.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })
          : num.toFixed(1);
      }
      return Math.abs(num) >= 10000
        ? Math.round(num).toLocaleString("en-US")
        : Math.round(num).toString();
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
    const href = buildTradingViewSymbolUrl(item);
    const titleHint =
      item.symbol === "NDC"
        ? `${item.label}（點擊檢視走勢與指標詳情）`
        : `${item.label}（點擊檢視站內走勢圖，Cmd/Ctrl+點擊直開 TradingView）`;
    return `<a class="${escapeHtml(cellClass)}"${marketAttr} data-quote-id="${escapeHtml(item.id || "")}" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(titleHint)}">
      <div class="macro-cell__main">
        <div class="macro-cell__title-row">
          <p class="market-cell__name">${escapeHtml(item.label)}</p>
          ${symbolHtml}
          <span class="market-cell__ext" aria-hidden="true">↗</span>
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
    </a>`;
  }

  function normalizeEditionGroup(rawGroup) {
    if (!rawGroup || !Array.isArray(rawGroup.items)) return null;
    if (Array.isArray(rawGroup.categories) && rawGroup.categories.length) {
      return rawGroup;
    }
    const catMap = new Map();
    for (const it of rawGroup.items) {
      const ck = it.category || it.group || "other";
      if (!catMap.has(ck)) {
        catMap.set(ck, { key: ck, label: it.categoryLabel || ck, items: [] });
      }
      catMap.get(ck).items.push(it);
    }
    return {
      ...rawGroup,
      indices: rawGroup.items.filter((x) => x.group === "index"),
      stocks: rawGroup.items.filter((x) => x.group !== "index"),
      categories: Array.from(catMap.values()),
    };
  }

  function getAllMarketItems(payload) {
    const out = [];
    const seen = new Set();
    const pushList = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const it of arr) {
        if (!it || typeof it !== "object") continue;
        const k = it.id || it.symbol;
        if (k && seen.has(k)) continue;
        if (k) seen.add(k);
        out.push(it);
      }
    };
    const edMap = payload?.edition_markets || payload?.macro?.edition_markets || state.editionMarketsCache || {};
    pushList(edMap.evening?.items);
    pushList(edMap.morning?.items);
    pushList(payload?.macro_indicators || payload?.macro?.macro_indicators || payload?.macro?.items);
    return out;
  }

  function renderTickerChip(item) {
    const digits = typeof item.digits === "number" ? item.digits : 2;
    const valStr = formatNumber(item.value, digits);
    const chg = Number(item.change || 0);
    const pct = Number(item.changePct || 0);
    const sign = chg > 0 ? "+" : "";
    const trend = chg > 0 ? "up" : chg < 0 ? "down" : "flat";
    const unit = item.unit || "";
    const deltaText = item.light ? String(item.light).split("（")[0] : `${sign}${pct.toFixed(2)}%`;
    const shortLabel = String(item.label || "")
      .replace(/期貨|殖利率| \(DXY\)|恐慌指數|紐約/g, "")
      .trim();
    const href = buildTradingViewSymbolUrl(item);
    return `<a class="ticker-chip" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" data-market="${escapeHtml(item.market || "us")}" data-quote-id="${escapeHtml(item.id || "")}" title="${escapeHtml(item.label)}（點擊檢視走勢圖）">
      <span class="ticker-chip__name">${escapeHtml(shortLabel)}</span>
      <span class="ticker-chip__val">${escapeHtml(valStr)}${unit === "%" ? "%" : ""}</span>
      <span class="ticker-chip__delta" data-trend="${trend}">${escapeHtml(deltaText)}</span>
    </a>`;
  }

  function renderFrontTicker(payload, marketKey) {
    const section = document.getElementById("front-ticker-section");
    const rail = document.getElementById("front-ticker-rail");
    if (!section || !rail || !payload) return;

    const edMap = payload.edition_markets || payload.macro?.edition_markets || state.editionMarketsCache || {};
    if (edMap && (edMap.morning || edMap.evening)) {
      state.editionMarketsCache = { ...state.editionMarketsCache, ...edMap };
    }

    const key = marketKey === "evening" ? "evening" : "morning";
    const isTw = key === "evening";
    section.setAttribute("data-market-convention", isTw ? "tw" : "us");
    document.querySelectorAll("[data-focus-market]").forEach((btn) => {
      const mk = btn.getAttribute("data-focus-market");
      btn.setAttribute("aria-pressed", mk === key ? "true" : "false");
    });

    const byId = new Map();
    for (const it of getAllMarketItems(payload)) {
      if (it.id) byId.set(it.id, it);
    }

    const ids = isTw
      ? ["twii", "twoii", "2330", "0050", "sp500", "us10y", "dxy", "gold"]
      : ["sp500", "nasdaq", "sox", "nvda", "tsm", "us10y", "dxy", "gold"];
    const picked = ids.map((id) => byId.get(id)).filter(Boolean);
    if (!picked.length) {
      section.hidden = true;
      return;
    }
    section.hidden = state.marketsCollapsed;
    rail.innerHTML = picked.map((it) => renderTickerChip(it)).join("");
  }

  function renderSearchMarketMatches(payload, newsCount) {
    const box = document.getElementById("search-market-matches");
    if (!box) return 0;
    const q = state.query.trim();
    if (!q || state.tab !== "all") {
      box.hidden = true;
      box.innerHTML = "";
      return 0;
    }
    const hits = filterMarketItems(getAllMarketItems(payload));
    if (!hits.length) {
      box.hidden = true;
      box.innerHTML = "";
      return 0;
    }
    const shown = hits.slice(0, 8);
    const cols = shown.length <= 2 ? "2" : shown.length === 3 ? "3" : "4";
    const subNote =
      newsCount === 0
        ? `<p class="macro-section__note">今日新聞無相符報導，以下為符合檢索之即時市場報價（點擊開啟走勢圖）</p>`
        : "";
    box.hidden = false;
    box.innerHTML = `<div class="search-market-matches__head">
      <h2>相符市場報價</h2>
      <button type="button" class="ticker-more-btn" data-open-markets-tab>前往市場數據查看熱圖 →</button>
    </div>
    ${subNote}
    <div class="market-grid" data-cols="${cols}">
      ${shown.map((it) => renderMarketCell(it, "market-cell")).join("")}
    </div>`;
    return hits.length;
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

    const vid = String(latest.videoId || "").trim();
    const litePlayerHtml = vid
      ? `<div class="yt-lite-player" data-yt-embed="${escapeHtml(vid)}">
          <button type="button" class="yt-lite-player__btn" data-yt-play="${escapeHtml(vid)}" aria-label="站內播放游庭皓本集影片：${escapeHtml(latest.title)}">
            <img src="https://i.ytimg.com/vi/${escapeHtml(vid)}/hqdefault.jpg" alt="${escapeHtml(latest.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
            <span class="yt-lite-player__badge"><span aria-hidden="true">▶</span> 站內即時播放</span>
          </button>
        </div>`
      : "";

    sec.innerHTML = `<div class="macro-section__head">
      <h2 id="yutinghao-heading">游庭皓的財經皓角｜早晨財經速解讀</h2>
      <p class="macro-section__note">${escapeHtml(brief.programName || "平日 08:30 至 09:00 直播")}</p>
    </div>
    <div class="yutinghao-grid">
      <article class="yutinghao-lead">
        ${litePlayerHtml}
        <h3><a href="${escapeHtml(latest.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(latest.title)}</a></h3>
        <p class="yutinghao-meta">發布：${escapeHtml(latest.publishedAt || "")} ｜ ${escapeHtml(brief.channelName || "游庭皓的財經皓角")}</p>
        ${outlineHtml}
        <div class="yutinghao-actions">
          <a class="yutinghao-btn" href="${escapeHtml(latest.url)}" target="_blank" rel="noopener noreferrer">觀看本集回放</a>
          <a class="yutinghao-btn yutinghao-btn--secondary" href="${escapeHtml(liveUrl)}" target="_blank" rel="noopener noreferrer">前往頻道直播間</a>
          <a class="yutinghao-btn yutinghao-btn--secondary" href="${escapeHtml(podUrl)}" target="_blank" rel="noopener noreferrer">收聽 Podcast</a>
        </div>
      </article>
      <aside class="yutinghao-chapters" aria-label="財經皓角重點摘要、時間軸與近期節目">
        ${
          ptsHtml
            ? `<details class="inline-disclosure">
                <summary><span>本集重點摘要</span><span class="inline-disclosure__hint"></span></summary>
                <div class="inline-disclosure__body"><ul class="yutinghao-summary">${ptsHtml}</ul></div>
              </details>`
            : ""
        }
        ${
          chapHtml
            ? `<details class="inline-disclosure">
                <summary><span>時間軸重點跳轉</span><span class="inline-disclosure__hint"></span></summary>
                <div class="inline-disclosure__body"><ul class="yutinghao-chapter-list">${chapHtml}</ul></div>
              </details>`
            : ""
        }
        ${
          recHtml
            ? `<details class="inline-disclosure">
                <summary><span>近期節目存檔</span><span class="inline-disclosure__hint"></span></summary>
                <div class="inline-disclosure__body"><ul class="yutinghao-recent-list">${recHtml}</ul></div>
              </details>`
            : ""
        }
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
      <img src="${escapeHtml(story.imageUrl)}" alt="${escapeHtml(story.title)}" loading="eager" decoding="async" referrerpolicy="no-referrer" data-fallback-story="${escapeHtml(story.id)}" />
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
        <span>檢視事實查核與原始出處</span>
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
    const isPerspOpen = state.expandedPerspectives.has(story.id);
    const sectionLabel = story.section === "deep" ? "深度專題" : "商業與科技";
    const perspBodyId = `persp-${story.id}`;

    const factsDisclosureHtml = facts.length
      ? `<details class="inline-disclosure">
          <summary><span>關鍵事實</span><span class="inline-disclosure__hint"></span></summary>
          <div class="inline-disclosure__body">
            <div class="core-facts-box">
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
          </div>
        </details>`
      : "";

    const hasMultiPersp = perspectives.length >= 2;
    const isSaved = isStorySaved(story.url, story.id);
    const isRead = isStoryRead(story.url, story.id);
    const sb = story.scoreBreakdown || {};
    const impTagsHtml = (story.impactCategories || [])
      .slice(0, 4)
      .map((c) => `<span class="context-tag">${escapeHtml(c)}</span>`)
      .join("");
    const meterRows = [
      ["跨媒體共鳴", Number(sb.resonance || 0), 35],
      ["實質結構影響", Number(sb.impact || 0), 35],
      ["數據事實密度", Number(sb.data || 0), 20],
      ["時效持久度", Number(sb.durability || 0), 10],
    ];
    const metersHtml = meterRows
      .map(
        ([lbl, val, mx]) => `<div class="context-meter">
          <div class="context-meter__row"><span>${lbl}</span><code>${val}/${mx}</code></div>
          <div class="context-meter__track"><span style="inline-size:${Math.min(100, Math.round((val / mx) * 100))}%"></span></div>
        </div>`
      )
      .join("");
    const contextFactsHtml = facts.length
      ? `<ul class="context-facts">${facts
          .map(
            (f) => `<li>${escapeHtml(f.text)}<span class="core-facts-list__sources">［${escapeHtml((f.confirmed_by || []).join("、"))}］</span></li>`
          )
          .join("")}</ul>`
      : "";
    const asideTitle = hasMultiPersp ? "媒體視角對照" : "編輯脈絡與數據卡";
    const asideSub = hasMultiPersp
      ? "跨媒體報導角度對照"
      : `綜合評分 ${story.score} / 100 · 核心事實與影響維度`;
    const asideBodyHtml = hasMultiPersp
      ? `<ul class="perspective-list">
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
        </ul>`
      : `<div class="context-panel">
          ${impTagsHtml ? `<div class="context-tags">${impTagsHtml}</div>` : ""}
          <div class="context-meters">${metersHtml}</div>
          ${contextFactsHtml}
        </div>`;

    return `<article class="lead-story${isRead ? " is-read" : ""}" data-story-id="${escapeHtml(story.id)}" data-story-url="${escapeHtml(story.url)}">
      <div class="lead-story__primary">
        <h3 class="lead-story__headline">
          <a href="${escapeHtml(story.url)}" target="_blank" rel="noopener noreferrer" data-story-link="${escapeHtml(story.id)}">${escapeHtml(story.title)}</a>
        </h3>
        <div class="story-meta">
          <span class="story-meta__item story-meta__score" data-toggle-story="${escapeHtml(story.id)}" title="${escapeHtml(SCORE_TOOLTIP)}" tabindex="0">重要性 ${escapeHtml(story.score)}</span>
          <span class="story-meta__item">${escapeHtml(story.source)}</span>
          <span class="story-meta__item">${escapeHtml(sectionLabel)}</span>
          <time class="story-meta__item" datetime="${escapeHtml(story.publishedAt || "")}">${escapeHtml(formatTime(story.publishedAt))}</time>
          <button type="button" class="bookmark-btn" data-bookmark-story="${escapeHtml(story.id)}" aria-pressed="${isSaved ? "true" : "false"}" aria-label="${isSaved ? "取消收藏" : "收藏此篇報導"}" title="${isSaved ? "取消收藏" : "收藏此篇報導"}">${isSaved ? "★" : "☆"}</button>
        </div>
        ${renderLeadMedia(story)}
        <p class="lead-story__summary">${escapeHtml(story.summary)}</p>
        ${factsDisclosureHtml}
        ${renderFactcheckDrawer(story, isOpen)}
      </div>
      <aside class="perspective-panel" aria-label="頭條 ${idx + 1} ${asideTitle}">
        <button type="button" class="perspective-mobile-toggle" data-toggle-perspective="${escapeHtml(story.id)}" aria-expanded="${isPerspOpen ? "true" : "false"}" aria-controls="${escapeHtml(perspBodyId)}">
          <span>${asideTitle}</span>
          <span data-toggle-label>${isPerspOpen ? "收合" : "展開"}</span>
        </button>
        <div id="${escapeHtml(perspBodyId)}" class="perspective-panel__body" data-open="${isPerspOpen ? "true" : "false"}">
          <div class="perspective-panel__inner">
            <div>
              <div class="perspective-panel__head">
                <h4>${asideTitle}</h4>
                <p class="perspective-panel__sub">${escapeHtml(asideSub)}</p>
              </div>
              ${asideBodyHtml}
            </div>
            ${
              story.unverified_notice
                ? `<div class="unverified-callout unverified-callout--warn" role="note">
                    <strong>單源提示：</strong>${escapeHtml(story.unverified_notice)}
                  </div>`
                : hasMultiPersp
                ? `<div class="unverified-callout" role="note">
                    <strong>多源核實：</strong>核心數據已經具名媒體或公開資料交叉確認。
                  </div>`
                : `<div class="unverified-callout" role="note">
                    <strong>編輯核實：</strong>由 ${escapeHtml(story.source)} 具名報導，含完整公開數據與事件脈絡。
                  </div>`
            }
          </div>
        </div>
      </aside>
    </article>`;
  }

  function renderSecondaryCard(story, isDeep) {
    const isOpen = state.expandedIds.has(story.id);
    const isSaved = isStorySaved(story.url, story.id);
    const isRead = isStoryRead(story.url, story.id);
    const hasImg = Boolean(story.imageUrl);
    const cardClass = `${isDeep ? "story-card story-card--deep" : "story-card"}${isRead ? " is-read" : ""}`;

    const bodyHtml = hasImg
      ? `<div class="story-card__body-split">
          <p class="story-card__summary">${escapeHtml(story.summary)}</p>
          <figure class="story-card__thumb">
            <img src="${escapeHtml(story.imageUrl)}" alt="${escapeHtml(story.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fallback-thumb="${escapeHtml(story.id)}" />
          </figure>
        </div>`
      : `<p class="story-card__summary">${escapeHtml(story.summary)}</p>`;

    return `<article class="${cardClass}" data-story-id="${escapeHtml(story.id)}" data-story-url="${escapeHtml(story.url)}">
      <h3 class="story-card__headline">
        <a href="${escapeHtml(story.url)}" target="_blank" rel="noopener noreferrer" data-story-link="${escapeHtml(story.id)}">${escapeHtml(story.title)}</a>
      </h3>
      <div class="story-meta">
        <span class="story-meta__item story-meta__score" data-toggle-story="${escapeHtml(story.id)}" title="${escapeHtml(SCORE_TOOLTIP)}" tabindex="0">重要性 ${escapeHtml(story.score)}</span>
        <span class="story-meta__item">${escapeHtml(story.mediaCount)} 家報導</span>
        <span class="story-meta__item">${escapeHtml(story.source)}</span>
        <time class="story-meta__item" datetime="${escapeHtml(story.publishedAt || "")}">${escapeHtml(formatTime(story.publishedAt))}</time>
        <button type="button" class="bookmark-btn" data-bookmark-story="${escapeHtml(story.id)}" aria-pressed="${isSaved ? "true" : "false"}" aria-label="${isSaved ? "取消收藏" : "收藏此篇報導"}" title="${isSaved ? "取消收藏" : "收藏此篇報導"}">${isSaved ? "★" : "☆"}</button>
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
    const colorTheme = theme === "dark" ? "dark" : "light";
    const config = {
      exchanges: [],
      dataSource: dataSource,
      grouping: "sector",
      blockSize: "market_cap_basic",
      blockColor: "change",
      locale: "zh_TW",
      symbolUrl: "",
      colorTheme: colorTheme,
      hasTopBar: false,
      isDataSetEnabled: false,
      isZoomEnabled: true,
      hasSymbolTooltip: true,
      isMonoSize: false,
      width: "100%",
      height: "100%",
    };
    return `https://www.tradingview-widget.com/embed-widget/stock-heatmap/?locale=zh_TW&theme=${encodeURIComponent(colorTheme)}#${encodeURIComponent(JSON.stringify(config))}`;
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
    if (TV_SPECIAL_URLS[sym]) return TV_SPECIAL_URLS[sym];
    if (item.market === "tw") {
      const code = sym.replace(/\.TWO?$/i, "");
      return `https://tw.tradingview.com/symbols/TWSE-${encodeURIComponent(code)}/`;
    }
    const cleanUs = sym.replace("-", ".");
    return `https://tw.tradingview.com/symbols/${encodeURIComponent(cleanUs)}/`;
  }

  function computeTreemapRects(entries, x, y, w, h, aspect) {
    if (!entries.length) return [];
    if (entries.length === 1) {
      return [{ entry: entries[0], x, y, w, h }];
    }
    const sorted = [...entries].sort((a, b) => b.weight - a.weight);
    const total = sorted.reduce((acc, e) => acc + e.weight, 0) || 1;

    let splitIdx = 1;
    if (sorted[0].weight / total < 0.36) {
      let acc = 0;
      let bestDiff = Infinity;
      for (let i = 0; i < sorted.length - 1; i++) {
        acc += sorted[i].weight;
        const diff = Math.abs(acc / total - 0.5);
        if (diff < bestDiff) {
          bestDiff = diff;
          splitIdx = i + 1;
        }
      }
    }

    const groupA = sorted.slice(0, splitIdx);
    const groupB = sorted.slice(splitIdx);
    const weightA = groupA.reduce((acc, e) => acc + e.weight, 0);
    const ratioA = Math.max(0.08, Math.min(0.92, weightA / total));

    if (w * aspect >= h) {
      const wA = w * ratioA;
      return [
        ...computeTreemapRects(groupA, x, y, wA, h, aspect),
        ...computeTreemapRects(groupB, x + wA, y, w - wA, h, aspect),
      ];
    }
    const hA = h * ratioA;
    return [
      ...computeTreemapRects(groupA, x, y, w, hA, aspect),
      ...computeTreemapRects(groupB, x, y + hA, w, h - hA, aspect),
    ];
  }

  function computeTreemapItemWeight(it) {
    const mc = Number(it.marketCap);
    if (Number.isFinite(mc) && mc > 0) {
      return Math.pow(mc, 0.52);
    }
    const val = Math.max(1, Number(it.value || 1));
    const vol = Math.max(1e5, Number(it.volume || 1e6));
    return Math.pow(val * vol, 0.45);
  }

  function renderSectorTreemapHeatmap(rawGroupData, convention, filterMode) {
    const groupData = normalizeEditionGroup(rawGroupData);
    if (!groupData || !Array.isArray(groupData.items)) {
      return `<p class="heatmap-caption">目前尚無市場行情資料。</p>`;
    }

    const rawCats = Array.isArray(groupData.categories) && groupData.categories.length
      ? groupData.categories.filter((c) => c.key !== "tw_index" && c.key !== "us_index")
      : [{ key: "all", label: convention === "tw" ? "台股" : "美股", items: groupData.items.filter((x) => x.group !== "index") }];

    const selectedCats = rawCats.filter((c) => {
      if (filterMode === "etf") return c.key === "tw_etf";
      if (filterMode === "stocks") return c.key !== "tw_etf";
      return true;
    });

    const sectors = selectedCats
      .map((cat) => {
        const items = filterMarketItems(cat.items || []);
        if (!items.length) return null;
        const weighted = items.map((it) => ({
          item: it,
          weight: computeTreemapItemWeight(it),
        }));
        const sumW = weighted.reduce((acc, x) => acc + x.weight, 0);
        const sectorWeight =
          cat.key === "tw_etf"
            ? Math.max(sumW, 1) * 1.15
            : Math.pow(Math.max(sumW, 1), 0.78);
        return {
          key: cat.key,
          label: cat.label,
          items: weighted,
          weight: sectorWeight,
        };
      })
      .filter(Boolean);

    if (!sectors.length) {
      return `<p class="heatmap-caption">無符合檢索條件之熱圖標的。</p>`;
    }

    const containerEl = document.getElementById("all-markets-section") || document.querySelector(".page-frame");
    const refW = Math.max(820, Math.min(1304, (containerEl?.clientWidth || window.innerWidth - 96) || 1180));
    const refH = 560;
    const canvasAspect = refW / refH;
    const sectorRects = computeTreemapRects(sectors, 0, 0, 100, 100, canvasAspect);

    const sectorHtml = sectorRects
      .map(({ entry: sec, x, y, w, h }) => {
        const secPxW = (refW * w) / 100;
        const secPxH = Math.max(40, (refH * h) / 100 - 24);
        const secAspect = Math.max(0.4, secPxW / secPxH);
        const nodeRects = computeTreemapRects(sec.items, 0, 0, 100, 100, secAspect);
        const nodesHtml = nodeRects
          .map(({ entry, x: nx, y: ny, w: nw, h: nh }) => {
            const it = entry.item;
            const pct = Number(it.changePct || 0);
            const chg = Number(it.change || 0);
            const sign = pct > 0 ? "+" : "";
            const chgSign = chg > 0 ? "+" : "";
            const bucket = classifyHeatBucket(pct);
            const code = String(it.symbol || "").replace(/\.TW$/i, "");
            const digits = typeof it.digits === "number" ? it.digits : 2;
            const valStr = formatNumber(it.value, digits);
            const chgStr = formatNumber(chg, digits);

            const pxW = (secPxW * nw) / 100;
            const pxH = (secPxH * nh) / 100;

            let tier = "xs";
            if (pxW >= 180 && pxH >= 120) tier = "xl";
            else if (pxW >= 128 && pxH >= 86) tier = "lg";
            else if (pxW >= 88 && pxH >= 60) tier = "md";
            else if (pxW >= 58 && pxH >= 38) tier = "sm";

            const showCode = pxW >= 88 && pxH >= 64;
            const showMeta = pxW >= 145 && pxH >= 98;
            const showPct = pxW >= 46 && pxH >= 32;
            const primaryText = pxW < 48 ? code : it.label;

            const ariaTip = `${it.label} (${code}) 現價 ${valStr}${it.unit ? " " + it.unit : ""} 漲跌 ${chgSign}${chgStr} (${sign}${pct.toFixed(2)}%)${it.mktcapView ? " 市值 " + it.mktcapView : ""}`;
            return `<a class="tv-treemap-node" data-heat="${bucket}" data-tier="${tier}" data-tt-name="${escapeHtml(it.label)}" data-tt-code="${escapeHtml(code)}" data-tt-price="${escapeHtml(valStr)}${it.unit ? " " + escapeHtml(it.unit) : ""}" data-tt-chg="${chgSign}${escapeHtml(chgStr)} (${sign}${pct.toFixed(2)}%)" data-tt-cap="${escapeHtml(it.mktcapView || "")}" data-tt-asof="${escapeHtml(it.asOf || "")}" style="left:${nx.toFixed(3)}%;top:${ny.toFixed(3)}%;width:${nw.toFixed(3)}%;height:${nh.toFixed(3)}%;" href="${escapeHtml(buildTradingViewSymbolUrl(it))}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(ariaTip)}">
              ${showCode ? `<span class="tv-treemap-node__code">${escapeHtml(code)}</span>` : ""}
              <span class="tv-treemap-node__name">${escapeHtml(primaryText)}</span>
              ${showPct ? `<span class="tv-treemap-node__pct">${sign}${pct.toFixed(2)}%</span>` : ""}
              ${showMeta ? `<span class="tv-treemap-node__meta">${escapeHtml(valStr)}${it.mktcapView ? ` · ${escapeHtml(it.mktcapView)}` : ""}</span>` : ""}
            </a>`;
          })
          .join("");

        return `<section class="tv-treemap-sector" style="left:${x.toFixed(3)}%;top:${y.toFixed(3)}%;width:${w.toFixed(3)}%;height:${h.toFixed(3)}%;" aria-label="${escapeHtml(sec.label)}">
          <div class="tv-treemap-sector__head">
            <span>${escapeHtml(sec.label)} ›</span>
          </div>
          <div class="tv-treemap-sector__body">${nodesHtml}</div>
        </section>`;
      })
      .join("");

    const mobileHtml = sectors
      .map((sec) => {
        const sorted = [...sec.items].sort((a, b) => b.weight - a.weight);
        const totalW = sorted.reduce((acc, x) => acc + x.weight, 0) || 1;
        const tilesHtml = sorted
          .map(({ item: it, weight }, idx) => {
            const pct = Number(it.changePct || 0);
            const sign = pct > 0 ? "+" : "";
            const bucket = classifyHeatBucket(pct);
            const code = String(it.symbol || "").replace(/\.TW$/i, "");
            const digits = typeof it.digits === "number" ? it.digits : 2;
            const valStr = formatNumber(it.value, digits);
            const isHero = idx === 0 && (weight / totalW >= 0.16 || sorted.length % 2 === 1);
            const priceText = isHero && it.mktcapView ? `${valStr} · ${it.mktcapView}` : valStr;
            return `<a class="tw-mobile-tile${isHero ? " tw-mobile-tile--hero" : ""}" data-heat="${bucket}" href="${escapeHtml(buildTradingViewSymbolUrl(it))}" target="_blank" rel="noopener noreferrer">
              <div class="tw-mobile-tile__top">
                <span class="tw-mobile-tile__name">${escapeHtml(it.label)}</span>
                <span class="tw-mobile-tile__code">${escapeHtml(code)}</span>
              </div>
              <div class="tw-mobile-tile__bottom">
                <span class="tw-mobile-tile__pct">${sign}${pct.toFixed(2)}%</span>
                <span class="tw-mobile-tile__price">${escapeHtml(priceText)}</span>
              </div>
            </a>`;
          })
          .join("");
        return `<section class="tw-mobile-sector" aria-label="${escapeHtml(sec.label)}">
          <h3 class="tw-mobile-sector__head">${escapeHtml(sec.label)}</h3>
          <div class="tw-mobile-grid">${tilesHtml}</div>
        </section>`;
      })
      .join("");

    const tvExternalTwUrl =
      "https://tw.tradingview.com/heatmap/stock/#%7B%22dataSource%22%3A%22AllTW%22%2C%22blockColor%22%3A%22change%22%2C%22blockSize%22%3A%22market_cap_basic%22%2C%22grouping%22%3A%22sector%22%7D";
    const captionHtml =
      convention === "tw"
        ? `<p class="heatmap-caption"><span>台股慣例：漲紅跌綠｜依即時市值與成交權重比例繪製（滑過檢視詳情，點擊開啟 TradingView 個股線圖）。</span><a href="${tvExternalTwUrl}" target="_blank" rel="noopener noreferrer">開啟 TradingView 官網台股熱圖 ↗</a></p>`
        : `<p class="heatmap-caption"><span>美股慣例：漲綠跌紅｜點擊任一色塊可直接開啟 TradingView 個股技術線圖。</span></p>`;

    return `<div class="tv-treemap-canvas" data-market-convention="${convention}">${sectorHtml}</div><div class="tw-mobile-heatmap" data-market-convention="${convention}">${mobileHtml}</div>${captionHtml}`;
  }

  function formatSyncClock(dt) {
    if (!dt) return "";
    const hh = String(dt.getHours()).padStart(2, "0");
    const mm = String(dt.getMinutes()).padStart(2, "0");
    const ss = String(dt.getSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }

  function getLiveSyncText() {
    if (state.lastQuoteSyncAt) {
      return `即時報價 ${formatSyncClock(state.lastQuoteSyncAt)} · 每 60 秒自動同步`;
    }
    return "每 60 秒自動同步即時報價";
  }

  function getHeatmapSourcesForScope(scope) {
    const twList = [
      { id: "tw_stocks", label: "台股市值" },
      { id: "tw_etf", label: "台股ETF" },
    ];
    const usList = [
      { id: "AllUSA", label: "美股市值" },
      { id: "SPX500", label: "美股S&P" },
      { id: "NASDAQ100", label: "美股 NASDAQ" },
    ];

    if (scope === "tw") return twList;
    if (scope === "us") return usList;
    return [...twList, ...usList];
  }

  function buildMacroBoardData(payload) {
    const macroItems =
      payload?.macro_indicators ||
      payload?.macro?.macro_indicators ||
      payload?.macro?.items ||
      [];
    if (!Array.isArray(macroItems) || macroItems.length === 0) return null;

    let cats = Array.isArray(payload?.macro?.categories) && payload.macro.categories.length
      ? payload.macro.categories
      : null;
    if (!cats) {
      const catMap = new Map();
      for (const it of macroItems) {
        const ck = it.category || "macro";
        if (!catMap.has(ck)) {
          catMap.set(ck, { key: ck, label: it.categoryLabel || "全球總經與原物料", items: [] });
        }
        catMap.get(ck).items.push(it);
      }
      cats = Array.from(catMap.values());
    }
    return {
      title: "全球總經與原物料",
      description: "涵蓋公債殖利率、主要匯率、能源、貴金屬、工業金屬、農產品與風險波動指標",
      categories: cats,
      items: macroItems,
    };
  }

  function getBoardsForScope(payload, scope) {
    const edMap =
      payload?.edition_markets ||
      payload?.macro?.edition_markets ||
      state.editionMarketsCache ||
      {};
    const twData = normalizeEditionGroup(edMap.evening || state.editionMarketsCache.evening);
    const usData = normalizeEditionGroup(edMap.morning || state.editionMarketsCache.morning);
    const macroData = buildMacroBoardData(payload);

    const boards = [];
    if ((scope === "all" || scope === "tw") && twData) {
      boards.push({ data: twData, conv: "tw", fallbackTitle: "台股大盤、ETF 與核心產業表現", fallbackDesc: "台股慣例：漲紅跌綠" });
    }
    if ((scope === "all" || scope === "us") && usData) {
      boards.push({ data: usData, conv: "us", fallbackTitle: "美股四大指數、科技巨頭與金融龍頭表現", fallbackDesc: "美股慣例：+ 漲綠 / - 跌紅" });
    }
    if ((scope === "all" || scope === "macro") && macroData) {
      boards.push({ data: macroData, conv: "us", fallbackTitle: "全球總經與原物料", fallbackDesc: "涵蓋公債殖利率、匯率、能源、原物料與風險波動" });
    }
    return { boards, twData, usData };
  }

  function renderMarketBoardsHtml(boards) {
    let totalMarketHits = 0;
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
          <h3>${escapeHtml(cat.label)}</h3>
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

    return { html: boardBlocks.join(""), hits: totalMarketHits };
  }

  function renderAllMarketsTab(payload) {
    const macroSec = document.getElementById("macro-section");
    const allMktsSec = document.getElementById("all-markets-section");
    const emptyState = document.getElementById("empty-state");
    if (!allMktsSec) return;

    if (macroSec) macroSec.hidden = true;

    const edMap =
      payload.edition_markets ||
      payload.macro?.edition_markets ||
      state.editionMarketsCache ||
      {};
    if (edMap && (edMap.morning || edMap.evening)) {
      state.editionMarketsCache = { ...state.editionMarketsCache, ...edMap };
    }

    const { boards, twData } = getBoardsForScope(payload, state.marketScope);

    const scopeToolbarHtml = `<div class="markets-hub-toolbar">
      <div class="markets-scope-tabs" role="group" aria-label="篩選市場區域">
        <button type="button" class="archive-sec-btn" data-market-scope="all" aria-pressed="${state.marketScope === "all" ? "true" : "false"}">全部</button>
        <button type="button" class="archive-sec-btn" data-market-scope="tw" aria-pressed="${state.marketScope === "tw" ? "true" : "false"}">台股</button>
        <button type="button" class="archive-sec-btn" data-market-scope="us" aria-pressed="${state.marketScope === "us" ? "true" : "false"}">美股</button>
        <button type="button" class="archive-sec-btn" data-market-scope="macro" aria-pressed="${state.marketScope === "macro" ? "true" : "false"}">總經</button>
      </div>
      <div class="markets-hub-toolbar__right">
        <span class="markets-live-status" data-live-quote-status>${escapeHtml(getLiveSyncText())}</span>
        <button type="button" class="utility-btn" data-refresh-quotes title="立即抓取最新即時報價">↻ 即時報價</button>
        <button type="button" class="utility-btn" data-toggle-heatmap aria-pressed="${state.heatmapCollapsed ? "true" : "false"}">${state.heatmapCollapsed ? "展開股票熱圖" : "收合股票熱圖"}</button>
      </div>
    </div>`;

    const heatmapSources = getHeatmapSourcesForScope(state.marketScope);
    if (!state.heatmapPinned && state.marketScope === "all") {
      state.heatmapSource = state.focusMarket === "evening" ? "tw_stocks" : "AllUSA";
    }
    if (!heatmapSources.some((s) => s.id === state.heatmapSource)) {
      state.heatmapSource = heatmapSources[0]?.id || "tw_stocks";
    }

    const isTwHeatmap = state.heatmapSource.startsWith("tw_");
    const heatmapHeading = isTwHeatmap ? "台股股票熱圖" : "美股股票熱圖";

    const theme = getEffectiveTheme();
    let heatmapBodyHtml = "";
    if (!state.heatmapCollapsed) {
      if (state.heatmapSource === "tw_stocks") {
        heatmapBodyHtml = `<div data-treemap-container>${renderSectorTreemapHeatmap(twData, "tw", "stocks")}</div>`;
      } else if (state.heatmapSource === "tw_etf") {
        heatmapBodyHtml = `<div data-treemap-container>${renderSectorTreemapHeatmap(twData, "tw", "etf")}</div>`;
      } else {
        const tvUrl = buildTradingViewHeatmapUrl(state.heatmapSource, theme);
        const tvExtUrl = `https://tw.tradingview.com/heatmap/stock/#%7B%22dataSource%22%3A%22${encodeURIComponent(state.heatmapSource)}%22%7D`;
        heatmapBodyHtml = `<div class="heatmap-frame-wrap" data-tv-wrap data-loaded="false">
          <div class="heatmap-skeleton" data-tv-skeleton>
            <div class="heatmap-skeleton__bar"></div>
            <p data-tv-skeleton-msg>正在載入 TradingView 互動式美股熱圖…</p>
            <a class="yutinghao-btn yutinghao-btn--secondary" href="${tvExtUrl}" target="_blank" rel="noopener noreferrer">直接開啟 TradingView 官網熱圖 ↗</a>
          </div>
          <iframe id="tv-heatmap-iframe" class="heatmap-iframe" data-tv-source="${escapeHtml(state.heatmapSource)}" src="${escapeHtml(tvUrl)}" title="TradingView 互動式美股熱圖" loading="lazy"></iframe>
        </div>
        <p class="heatmap-caption"><span>資料來源：TradingView 官方即時美股熱圖（依市值面積與當日漲跌幅著色，支援滾輪縮放、產業鑽取與深／淺色主題自動切換）。</span><a href="${tvExtUrl}" target="_blank" rel="noopener noreferrer">開啟官網全螢幕 ↗</a></p>`;
      }
    }

    const heatmapPanelHtml = `<section id="heatmap-section" class="heatmap-panel" aria-labelledby="heatmap-heading">
      <div class="heatmap-header">
        <h2 id="heatmap-heading">${escapeHtml(heatmapHeading)}</h2>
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

    const renderedBoards = renderMarketBoardsHtml(boards);

    if (renderedBoards.hits === 0 && state.query.trim()) {
      allMktsSec.hidden = false;
      allMktsSec.innerHTML = scopeToolbarHtml;
      if (emptyState) emptyState.hidden = false;
      return;
    }

    if (emptyState) emptyState.hidden = true;
    allMktsSec.hidden = false;
    allMktsSec.innerHTML =
      scopeToolbarHtml +
      (state.marketScope !== "macro" ? heatmapPanelHtml : "") +
      `<div data-markets-boards-container>${renderedBoards.html}</div>`;

    bindTradingViewIframeLoader();
  }

  function bindTradingViewIframeLoader() {
    const iframe = document.getElementById("tv-heatmap-iframe");
    const wrap = iframe?.closest("[data-tv-wrap]");
    if (!iframe || !wrap) return;
    let settled = false;
    const markDone = () => {
      settled = true;
      wrap.setAttribute("data-loaded", "true");
    };
    iframe.addEventListener("load", markDone, { once: true });
    setTimeout(() => {
      if (!settled && wrap.isConnected) {
        const msg = wrap.querySelector("[data-tv-skeleton-msg]");
        if (msg) msg.textContent = "TradingView 外部熱圖回應較慢，請稍候或點擊下方前往官網檢視";
      }
    }, 7000);
  }

  function renderExecBriefing(payload) {
    const sec = document.getElementById("exec-briefing-section");
    const list = document.getElementById("exec-briefing-list");
    if (!sec || !list) return;
    const pts = Array.isArray(payload?.dailyBriefing?.points) ? payload.dailyBriefing.points : [];
    if (!pts.length || state.tab !== "all" || state.query.trim() || state.savedOnly) {
      sec.hidden = true;
      return;
    }
    sec.hidden = false;
    list.innerHTML = pts
      .slice(0, 3)
      .map((pt, i) => `<li><span class="exec-briefing__idx">0${i + 1}</span><span>${escapeHtml(pt)}</span></li>`)
      .join("");
  }

  function buildLargeChartSvg(history, isUp, market) {
    const pts = Array.isArray(history) ? history.map(Number).filter((n) => Number.isFinite(n)) : [];
    if (pts.length < 2) {
      return { svg: "", min: null, max: null };
    }
    const w = 460;
    const h = 140;
    const padX = 12;
    const padY = 14;
    const min = Math.min(...pts);
    const max = Math.max(...pts);
    const span = max - min || 1;
    const coords = pts.map((v, i) => {
      const x = padX + (i / (pts.length - 1)) * (w - padX * 2);
      const y = h - padY - ((v - min) / span) * (h - padY * 2);
      return [x, y];
    });
    const linePts = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    const areaPts = `${padX},${h - padY} ${linePts} ${w - padX},${h - padY}`;
    const last = coords[coords.length - 1];
    const strokeVar =
      market === "tw"
        ? isUp
          ? "var(--color-error)"
          : "var(--color-accent)"
        : isUp
        ? "var(--color-accent)"
        : "var(--color-error)";
    const svg = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="近期 15 筆走勢折線圖">
      <line x1="${padX}" y1="${padY}" x2="${w - padX}" y2="${padY}" stroke="var(--color-rule)" stroke-dasharray="3 3" stroke-width="1" />
      <line x1="${padX}" y1="${h - padY}" x2="${w - padX}" y2="${h - padY}" stroke="var(--color-rule)" stroke-dasharray="3 3" stroke-width="1" />
      <polygon points="${areaPts}" fill="${strokeVar}" opacity="0.12" />
      <polyline fill="none" stroke="${strokeVar}" stroke-width="2.2" points="${linePts}" />
      <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="4" fill="${strokeVar}" />
    </svg>`;
    return { svg, min, max };
  }

  function openQuoteModal(quoteId) {
    const modal = document.getElementById("quote-modal");
    const body = document.getElementById("quote-modal-body");
    if (!modal || !body || !state.payload) return;
    const item = getAllMarketItems(state.payload).find((x) => x.id === quoteId);
    if (!item) return;

    const digits = typeof item.digits === "number" ? item.digits : 2;
    const valStr = formatNumber(item.value, digits);
    const chg = Number(item.change || 0);
    const pct = Number(item.changePct || 0);
    const sign = chg > 0 ? "+" : "";
    const trend = chg > 0 ? "up" : chg < 0 ? "down" : "flat";
    const deltaText = item.light
      ? `${item.light}（${sign}${formatNumber(chg, digits)} ${item.unit || ""}）`
      : `${sign}${formatNumber(chg, digits)} (${sign}${pct.toFixed(2)}%)`;
    const { svg, min, max } = buildLargeChartSvg(item.history, chg >= 0, item.market);
    const tvUrl = buildTradingViewSymbolUrl(item);
    const searchKey = String(item.label || "")
      .replace(/\s*\([^)]*\)/g, "")
      .replace(/期貨|殖利率|恐慌指數|紐約|CBOT|大盤/g, "")
      .trim()
      .split(/\s+/)[0];

    body.setAttribute("data-market", item.market || "us");
    body.innerHTML = `<div class="editorial-modal__head">
      <div>
        <h2 id="quote-modal-title">${escapeHtml(item.label)}</h2>
        <div class="editorial-modal__sub">${escapeHtml(item.symbol || "")}${item.categoryLabel ? ` · ${escapeHtml(item.categoryLabel)}` : ""}</div>
      </div>
      <button type="button" class="editorial-modal__close" data-close-modal aria-label="關閉走勢視窗">✕</button>
    </div>
    <div class="quote-modal__hero">
      <div class="quote-modal__price">${escapeHtml(valStr)}${item.unit ? ` <span class="macro-cell__unit">${escapeHtml(item.unit)}</span>` : ""}</div>
      <div class="quote-modal__delta" data-trend="${trend}">${escapeHtml(deltaText)}</div>
    </div>
    ${
      svg
        ? `<div class="quote-modal__chart">
            ${svg}
            <div class="quote-modal__range">
              <span>區間低點：${escapeHtml(formatNumber(min, digits))}</span>
              <span>區間高點：${escapeHtml(formatNumber(max, digits))}</span>
              <span>資料日：${escapeHtml(item.asOf || "—")}</span>
            </div>
          </div>`
        : ""
    }
    <dl class="quote-modal__stats">
      <div><dt>資料來源</dt><dd>${escapeHtml(item.source || "即時報價")}</dd></div>
      <div><dt>${item.mktcapView ? "市值規模" : "漲跌慣例"}</dt><dd>${escapeHtml(item.mktcapView || (item.market === "tw" ? "台股漲紅跌綠" : "美股漲綠跌紅"))}</dd></div>
      <div><dt>資料日期</dt><dd>${escapeHtml(item.asOf || "—")}</dd></div>
    </dl>
    <div class="quote-modal__actions">
      <a class="yutinghao-btn" href="${escapeHtml(tvUrl)}" target="_blank" rel="noopener noreferrer">${item.symbol === "NDC" ? "前往國發會景氣專頁 ↗" : "開啟 TradingView 進階線圖 ↗"}</a>
      ${
        searchKey
          ? `<button type="button" class="yutinghao-btn yutinghao-btn--secondary" data-search-from-quote="${escapeHtml(searchKey)}">搜尋「${escapeHtml(searchKey)}」相關新聞</button>`
          : ""
      }
    </div>`;
    modal.hidden = false;
    body.querySelector("[data-close-modal]")?.focus();
  }

  function closeAllModals() {
    const qm = document.getElementById("quote-modal");
    const km = document.getElementById("kbd-modal");
    let closed = false;
    if (qm && !qm.hidden) {
      qm.hidden = true;
      closed = true;
    }
    if (km && !km.hidden) {
      km.hidden = true;
      closed = true;
    }
    return closed;
  }

  function updateMasthead(payload) {
    const dateNode = document.getElementById("masthead-date");
    const issueNode = document.getElementById("masthead-issue");
    const statsNode = document.getElementById("masthead-stats");
    document.title = "Kyle’s News｜現代商業與深度時事新聞";
    if (issueNode && payload?.archiveMeta?.totalDays) {
      issueNode.textContent = `Vol. 1 · No. ${Math.max(1, Number(payload.archiveMeta.totalDays))}`;
    }
    if (dateNode) {
      const compactUpdated = formatCompactUpdated(payload.date || "", payload.updatedAt || "");
      dateNode.textContent = `${payload.date || ""} ${payload.weekday || ""}${compactUpdated ? ` · ${compactUpdated}` : ""}`;
    }
    updateFreshnessLabel();
    renderMarketSessionPills();
    updateSavedFilterButton();
    if (statsNode && payload.stats) {
      statsNode.textContent = `本期收錄 ${payload.stats.passed} 則報導（>=${payload.threshold || 80} 分）｜ 即時掃描 ${payload.stats.articlesAnalysed} 篇來源文章`;
    }

    document.querySelectorAll("[data-tab]").forEach((btn) => {
      const t = btn.getAttribute("data-tab");
      btn.setAttribute("aria-pressed", t === state.tab ? "true" : "false");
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
      "front-ticker-section",
      "exec-briefing-section",
      "search-market-matches",
      "saved-banner",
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
        all: "搜尋新聞或代碼 ( / )",
        markets: "篩選名稱、代碼或市場",
        business_tech: "搜尋商業與科技報導",
        deep: "搜尋深度專題報導",
        archive: "搜尋歷日標題或來源",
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
            const saved = isStorySaved(it.url, "");
            const read = isStoryRead(it.url, "");
            return `<li class="archive-item${read ? " is-read" : ""}" data-archive-url="${escapeHtml(it.url)}">
              <div class="archive-item__head">
                <h4 class="archive-item__title">
                  <a href="${escapeHtml(it.url)}" target="_blank" rel="noopener noreferrer" data-archive-link="${escapeHtml(it.url)}">${escapeHtml(it.title)}</a>
                </h4>
                <div class="archive-item__meta">
                  <span>${escapeHtml(it.source || "")}</span>
                  <span aria-hidden="true">·</span>
                  <span class="archive-item__section">${escapeHtml(secLabel)}</span>
                  <button type="button" class="bookmark-btn" data-bookmark-archive="${escapeHtml(it.url)}" data-arch-title="${escapeHtml(it.title)}" data-arch-source="${escapeHtml(it.source || "")}" data-arch-section="${escapeHtml(it.section || "business_tech")}" data-arch-outline="${escapeHtml(it.outline || "")}" aria-pressed="${saved ? "true" : "false"}" aria-label="${saved ? "取消收藏" : "收藏此篇歸檔報導"}" title="${saved ? "取消收藏" : "收藏此篇歸檔報導"}">${saved ? "★" : "☆"}</button>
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

    updateMasthead(payload);
    syncTabVisibility();
    renderColophon(payload);

    if (state.savedOnly) {
      const savedBanner = document.getElementById("saved-banner");
      const savedEntries = Object.values(state.savedStories).sort((a, b) =>
        String(b.savedAt || "").localeCompare(String(a.savedAt || ""))
      );
      if (savedBanner) {
        savedBanner.hidden = false;
        savedBanner.innerHTML = `<span><strong>我的收藏清單</strong>（共 ${savedEntries.length} 篇，本機離線保存）</span>
          <div class="saved-banner__actions">
            ${state.readUrls.size > 0 ? `<button type="button" class="utility-btn" data-clear-read>清除已讀標記</button>` : ""}
            <button type="button" class="utility-btn" data-toggle-saved-view>返回正常檢視</button>
          </div>`;
      }
      const pureSection = document.getElementById("pure-grid-section");
      const pureHeading = document.getElementById("pure-grid-heading");
      const pureDesc = document.getElementById("pure-grid-desc");
      const pureContainer = document.getElementById("pure-grid-container");
      const emptyState = document.getElementById("empty-state");
      if (!savedEntries.length) {
        if (emptyState) {
          emptyState.hidden = false;
          const h3 = emptyState.querySelector("h3");
          const p = emptyState.querySelector("p");
          if (h3) h3.textContent = "目前尚未收藏任何報導";
          if (p) p.textContent = "點擊任一新聞卡片右側的「☆」即可加入離線收藏，方便稍後細讀。";
        }
        return;
      }
      const liveByUrl = new Map((payload.stories || []).map((s) => [s.url, s]));
      if (pureSection && pureContainer) {
        pureSection.hidden = false;
        if (pureHeading) pureHeading.textContent = "已收藏報導";
        if (pureDesc) pureDesc.textContent = "包含本期收藏與過往歷史歸檔收藏文章";
        pureContainer.innerHTML = savedEntries
          .map((item) => {
            const live = liveByUrl.get(item.url);
            if (live) return renderSecondaryCard(live, live.section === "deep");
            const isRead = isStoryRead(item.url, item.id);
            return `<article class="story-card${item.section === "deep" ? " story-card--deep" : ""}${isRead ? " is-read" : ""}" data-story-id="${escapeHtml(item.id || item.url)}" data-story-url="${escapeHtml(item.url)}">
              <h3 class="story-card__headline"><a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" data-story-link="${escapeHtml(item.id || item.url)}">${escapeHtml(item.title)}</a></h3>
              <div class="story-meta">
                <span class="story-meta__item">${escapeHtml(item.source || "歷史歸檔")}</span>
                <span class="story-meta__item">${item.section === "deep" ? "深度專題" : "商業與科技"}</span>
                <button type="button" class="bookmark-btn" data-bookmark-archive="${escapeHtml(item.url)}" aria-pressed="true" aria-label="取消收藏" title="取消收藏">★</button>
              </div>
              <p class="story-card__summary">${escapeHtml(item.outline || "")}</p>
            </article>`;
          })
          .join("");
      }
      bindImageFallbacks();
      return;
    }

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

    // 全部總覽（方案 A：單列精簡快覽報價帶 → 30 秒今日速讀 → 今日焦點頭條 → 財經皓角 → 商業與深度專題）
    renderFrontTicker(payload, state.focusMarket);
    renderExecBriefing(payload);

    const filtered = filterStories(allStories, null);
    const marketHitsCount = renderSearchMarketMatches(payload, filtered.length);
    const ytSec = document.getElementById("yutinghao-section");
    if (ytSec) ytSec.hidden = Boolean(state.query.trim());
    if (!state.query.trim()) renderYutinghaoBriefing(payload);

    if (filtered.length === 0) {
      if (emptyState) {
        const h3 = emptyState.querySelector("h3");
        const p = emptyState.querySelector("p");
        if (h3) h3.textContent = "無符合條件之報導";
        if (p) p.textContent = "目前分類或檢索字詞下沒有相符的新聞，請重設篩選以瀏覽本期完整內容。";
        emptyState.hidden = marketHitsCount > 0;
      }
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
      if (state.tab === "markets" && state.marketScope && state.marketScope !== "all") {
        url.searchParams.set("scope", state.marketScope);
      } else {
        url.searchParams.delete("scope");
      }
      if (state.tab === "markets" && state.marketScope !== "macro" && state.heatmapPinned && state.heatmapSource) {
        url.searchParams.set("heatmap", state.heatmapSource);
      } else {
        url.searchParams.delete("heatmap");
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
      const scopeParam = params.get("scope");
      if (scopeParam && ["all", "tw", "us", "macro"].includes(scopeParam)) {
        state.marketScope = scopeParam;
        if (scopeParam === "tw") state.heatmapSource = "tw_stocks";
        else if (scopeParam === "us") state.heatmapSource = "AllUSA";
      }
      const heatmapParam = params.get("heatmap");
      if (heatmapParam && ["tw_stocks", "tw_etf", "AllUSA", "SPX500", "NASDAQ100"].includes(heatmapParam)) {
        state.heatmapSource = heatmapParam;
        state.heatmapPinned = true;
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

  function parseCnbcNum(raw) {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).replace(/[,%+\s]/g, "").trim();
    if (!s || s === "-" || s === "--" || s.toUpperCase() === "UNCH" || s.toUpperCase() === "N/A") {
      return null;
    }
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function parseMktCap(raw) {
    if (!raw) return null;
    let s = String(raw).replace(/[,$\s]/g, "").toUpperCase();
    let mult = 1;
    if (s.endsWith("T")) {
      mult = 1e12;
      s = s.slice(0, -1);
    } else if (s.endsWith("B")) {
      mult = 1e9;
      s = s.slice(0, -1);
    } else if (s.endsWith("M")) {
      mult = 1e6;
      s = s.slice(0, -1);
    } else if (s.endsWith("K")) {
      mult = 1e3;
      s = s.slice(0, -1);
    }
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n * mult : null;
  }

  function collectAllMarketItemRefs() {
    const refs = [];
    const seen = new Set();
    const pushList = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const it of arr) {
        if (it && typeof it === "object" && !seen.has(it)) {
          seen.add(it);
          refs.push(it);
        }
      }
    };
    const p = state.payload;
    if (p) {
      pushList(p.macro_indicators);
      pushList(p.macro?.items);
      pushList(p.macro?.macro_indicators);
      if (Array.isArray(p.macro?.categories)) {
        for (const c of p.macro.categories) pushList(c.items);
      }
      pushList(p.market_focus);
      const edMaps = [p.edition_markets, p.macro?.edition_markets, state.editionMarketsCache];
      for (const em of edMaps) {
        if (!em || typeof em !== "object") continue;
        for (const grp of Object.values(em)) {
          if (!grp || typeof grp !== "object") continue;
          pushList(grp.items);
          pushList(grp.indices);
          pushList(grp.stocks);
          pushList(grp.featuredItems);
          if (Array.isArray(grp.categories)) {
            for (const c of grp.categories) pushList(c.items);
          }
        }
      }
    }
    return refs;
  }

  function refreshMarketsDomInPlace() {
    const p = state.payload;
    if (!p) return;
    if (state.tab === "all") {
      renderFrontTicker(p, state.focusMarket);
      if (state.query.trim()) {
        const filtered = filterStories(Array.isArray(p.stories) ? p.stories : [], null);
        renderSearchMarketMatches(p, filtered.length);
      }
    } else if (state.tab === "markets") {
      const statusEl = document.querySelector("[data-live-quote-status]");
      if (statusEl) statusEl.textContent = getLiveSyncText();

      const { boards, twData } = getBoardsForScope(p, state.marketScope);
      const treemapBox = document.querySelector("[data-treemap-container]");
      if (treemapBox && !state.heatmapCollapsed) {
        if (state.heatmapSource === "tw_stocks") {
          treemapBox.innerHTML = renderSectorTreemapHeatmap(twData, "tw", "stocks");
        } else if (state.heatmapSource === "tw_etf") {
          treemapBox.innerHTML = renderSectorTreemapHeatmap(twData, "tw", "etf");
        }
      }

      const boardsBox = document.querySelector("[data-markets-boards-container]");
      if (boardsBox) {
        boardsBox.innerHTML = renderMarketBoardsHtml(boards).html;
      }
    }
  }

  async function refreshLiveMarketQuotes({ silent = false } = {}) {
    if (state.quoteSyncInFlight || !state.payload) return false;
    const refs = collectAllMarketItemRefs();
    const syms = Array.from(new Set(refs.map((it) => it.cnbcSymbol).filter(Boolean)));
    if (!syms.length) return false;

    const quoteBtn = document.querySelector("[data-refresh-quotes]");
    if (!silent && quoteBtn) {
      quoteBtn.disabled = true;
      quoteBtn.textContent = "同步中…";
    }

    state.quoteSyncInFlight = true;
    try {
      const chunks = [];
      for (let i = 0; i < syms.length; i += 28) {
        chunks.push(syms.slice(i, i + 28));
      }

      const quoteMap = new Map();
      await Promise.all(
        chunks.map(async (chunk) => {
          const url =
            `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol` +
            `?symbols=${encodeURIComponent(chunk.join("|"))}` +
            `&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&events=1&_=${Date.now()}`;
          const resp = await fetch(url, { cache: "no-store" });
          if (!resp.ok) return;
          const json = await resp.json();
          const rawList = json?.FormattedQuoteResult?.FormattedQuote;
          const arr = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
          for (const q of arr) {
            if (q && q.symbol) quoteMap.set(q.symbol, q);
          }
        })
      );

      let updatedAny = false;
      const changedDirections = new Map();
      for (const it of refs) {
        if (!it.cnbcSymbol || !quoteMap.has(it.cnbcSymbol)) continue;
        const q = quoteMap.get(it.cnbcSymbol);
        const val = parseCnbcNum(q.last);
        if (val === null || val <= 0) continue;

        const rawDt = String(q.last_time || "");
        const qAsOf = /^\d{4}-\d{2}-\d{2}/.test(rawDt) ? rawDt.slice(0, 10) : "";
        if (it.asOf && qAsOf && qAsOf < it.asOf) {
          continue;
        }

        const isUnch = String(q.change || "").trim().toUpperCase() === "UNCH";
        const prev = parseCnbcNum(q.previous_day_closing);
        let chg = parseCnbcNum(q.change);
        let pct = parseCnbcNum(q.change_pct);
        if (chg === null && prev) chg = Number((val - prev).toFixed(4));
        if (it.unit === "%" && chg !== null) {
          const prevYield = val - chg;
          pct = prevYield > 0 ? Number(((chg / prevYield) * 100).toFixed(2)) : 0;
        } else if (pct === null && prev && chg !== null) {
          pct = Number(((chg / prev) * 100).toFixed(2));
        }

        const keepHolidayDelta =
          isUnch && (!qAsOf || qAsOf === it.asOf) && Math.abs(Number(it.change || 0)) > 1e-6;

        const oldVal = Number(it.value);
        const nextVal = Number(val.toFixed(4));
        if (Number.isFinite(oldVal) && Math.abs(nextVal - oldVal) > 1e-6 && it.id) {
          changedDirections.set(it.id, nextVal > oldVal ? "up" : "down");
        }
        it.value = nextVal;
        if (!keepHolidayDelta && chg !== null) {
          it.change = Number(chg.toFixed(4));
          it.changePct = Number((pct ?? 0).toFixed(2));
        }
        if (qAsOf) it.asOf = qAsOf;
        if (q.mktcapView) {
          it.mktcapView = String(q.mktcapView).trim();
          const parsedMc = parseMktCap(q.mktcapView);
          if (parsedMc) it.marketCap = parsedMc;
        }
        const vol = parseCnbcNum(q.volume);
        if (vol !== null) it.volume = vol;

        if (Array.isArray(it.history) && it.history.length > 0) {
          const lastPt = Number(it.history[it.history.length - 1]);
          if (Math.abs(lastPt - it.value) > 1e-6) {
            it.history[it.history.length - 1] = it.value;
          }
        }
        updatedAny = true;
      }

      if (updatedAny) {
        state.lastQuoteSyncAt = new Date();
        refreshMarketsDomInPlace();
        if (changedDirections.size > 0) {
          changedDirections.forEach((dir, qid) => {
            document.querySelectorAll(`[data-quote-id="${CSS.escape(qid)}"]`).forEach((node) => {
              node.classList.remove("tick-flash-up", "tick-flash-down");
              void node.offsetWidth;
              node.classList.add(dir === "up" ? "tick-flash-up" : "tick-flash-down");
              setTimeout(() => node.classList.remove("tick-flash-up", "tick-flash-down"), 820);
            });
          });
        }
      }
      if (!silent && quoteBtn) {
        quoteBtn.textContent = `✓ 已同步`;
        setTimeout(() => {
          const b = document.querySelector("[data-refresh-quotes]");
          if (b) {
            b.textContent = "↻ 即時報價";
            b.disabled = false;
          }
        }, 1600);
      }
      return updatedAny;
    } catch (_err) {
      if (!silent && quoteBtn) {
        quoteBtn.textContent = "↻ 重試報價";
        quoteBtn.disabled = false;
      }
      return false;
    } finally {
      state.quoteSyncInFlight = false;
    }
  }

  let syncBannerHideTimer = null;

  function showSyncBanner(message, { tone = "info", autoHideMs = 0 } = {}) {
    const el = document.getElementById("sync-banner");
    if (!el) return;
    if (syncBannerHideTimer) {
      clearTimeout(syncBannerHideTimer);
      syncBannerHideTimer = null;
    }
    el.setAttribute("data-tone", tone);
    el.textContent = message;
    el.hidden = false;
    if (autoHideMs > 0) {
      syncBannerHideTimer = setTimeout(() => {
        el.hidden = true;
      }, autoHideMs);
    }
  }

  function pollForFreshCloudNews(prevGeneratedAt) {
    if (state.cloudRefreshPolling) return;
    state.cloudRefreshPolling = true;
    let attempts = 0;
    const maxAttempts = 15;

    const tick = async () => {
      attempts += 1;
      try {
        const resp = await fetch(`./daily_news.json?t=${Date.now()}`, { cache: "no-store" });
        if (resp.ok) {
          const fresh = await resp.json();
          if (fresh && fresh.generatedAt && fresh.generatedAt !== prevGeneratedAt) {
            state.payload = fresh;
            state.lastCheckedAt = Date.now();
            state.cloudRefreshPolling = false;
            renderAll();
            await refreshLiveMarketQuotes({ silent: true });
            showSyncBanner("✓ 雲端最新新聞與即時報價已自動換上", { tone: "info", autoHideMs: 4500 });
            return;
          }
        }
      } catch (_err) {
        // continue polling
      }
      if (attempts >= maxAttempts) {
        state.cloudRefreshPolling = false;
        showSyncBanner("雲端排程仍在部署中，稍後將自動同步最新新聞", { tone: "info", autoHideMs: 4000 });
        return;
      }
      setTimeout(tick, 10 * 1000);
    };

    setTimeout(tick, 12 * 1000);
  }

  async function triggerCloudNewsRefresh({ manual = false } = {}) {
    if (window.location.protocol === "file:") return null;
    const prevGeneratedAt = state.payload?.generatedAt || "";
    try {
      const resp = await fetch(CLOUD_REFRESH_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: manual ? "manual" : "stale" }),
      });
      if (!resp.ok) {
        if (manual) {
          showSyncBanner("已同步即時報價；雲端新聞服務暫時繁忙，稍後將自動更新", { tone: "warn", autoHideMs: 4000 });
        }
        return null;
      }
      const res = await resp.json();
      if (res.status === "triggered" || res.status === "running") {
        showSyncBanner(res.message || "正在雲端重新抓取最新新聞（約 50 秒完成後自動換上），報價已同步最新…");
        pollForFreshCloudNews(prevGeneratedAt);
      } else if (res.status === "cooldown" && manual) {
        showSyncBanner(res.message || "新聞甫於近期更新完成，已同步最新即時報價", { autoHideMs: 3800 });
      }
      return res;
    } catch (_err) {
      if (manual) {
        showSyncBanner("已同步最新即時報價（雲端新聞連線逾時，稍後可再試）", { tone: "warn", autoHideMs: 3500 });
      }
      return null;
    }
  }

  async function refreshLatestNews({ silent = false, triggerCloud = false } = {}) {
    const btn = document.getElementById("refresh-news-btn");
    if (!silent && btn) {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.textContent = "同步中…";
    }
    try {
      const resp = await fetch(`./daily_news.json?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const fresh = await resp.json();
      const changed = !state.payload || fresh.generatedAt !== state.payload.generatedAt;
      state.payload = fresh;
      state.lastCheckedAt = Date.now();
      if (!silent && (state.tab === "archive" || state.archive)) {
        await loadArchiveData(true);
      }
      if (!silent || changed) {
        renderAll();
      }
      await refreshLiveMarketQuotes({ silent: true });
      if (triggerCloud) {
        triggerCloudNewsRefresh({ manual: !silent });
      }
      if (!silent && btn) {
        const hhmm = formatSyncClock(state.lastQuoteSyncAt || new Date()).slice(0, 5);
        btn.textContent = `✓ 已同步 ${hhmm}`;
        setTimeout(() => {
          btn.textContent = "↻ 更新";
          btn.disabled = false;
        }, 1800);
      }
    } catch (_err) {
      if (!silent && btn) {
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

      const closeModalEl = ev.target.closest("[data-close-modal]");
      if (closeModalEl) {
        closeAllModals();
        return;
      }

      const kbdHelpBtn = ev.target.closest("[data-open-kbd-help]");
      if (kbdHelpBtn) {
        const km = document.getElementById("kbd-modal");
        if (km) {
          km.hidden = false;
          km.querySelector("[data-close-modal]")?.focus();
        }
        return;
      }

      const quoteLink = ev.target.closest("[data-quote-id]");
      if (quoteLink && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && ev.button === 0) {
        const qid = quoteLink.getAttribute("data-quote-id");
        if (qid && state.payload) {
          ev.preventDefault();
          openQuoteModal(qid);
          return;
        }
      }

      const searchFromQuoteBtn = ev.target.closest("[data-search-from-quote]");
      if (searchFromQuoteBtn) {
        const kw = searchFromQuoteBtn.getAttribute("data-search-from-quote") || "";
        closeAllModals();
        state.savedOnly = false;
        state.tab = "all";
        state.query = kw;
        const input = document.getElementById("news-search");
        if (input) input.value = kw;
        syncUrlState();
        renderAll();
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      const ytPlayBtn = ev.target.closest("[data-yt-play]");
      if (ytPlayBtn) {
        const vid = ytPlayBtn.getAttribute("data-yt-play");
        const box = ytPlayBtn.closest(".yt-lite-player");
        if (vid && box) {
          box.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(vid)}?autoplay=1&rel=0" title="游庭皓的財經皓角 YouTube 播放器" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
        }
        return;
      }

      const savedViewBtn = ev.target.closest("[data-toggle-saved-view]");
      if (savedViewBtn) {
        state.savedOnly = !state.savedOnly;
        renderAll();
        return;
      }

      const clearReadBtn = ev.target.closest("[data-clear-read]");
      if (clearReadBtn) {
        state.readUrls.clear();
        persistReadSet(state.readUrls);
        applySavedAndReadClassesToDom();
        if (state.savedOnly) renderAll();
        return;
      }

      const bmStoryBtn = ev.target.closest("[data-bookmark-story]");
      if (bmStoryBtn) {
        const sid = bmStoryBtn.getAttribute("data-bookmark-story");
        const story = (state.payload?.stories || []).find((s) => s.id === sid);
        const card = bmStoryBtn.closest("article[data-story-id]");
        const url = story?.url || card?.getAttribute("data-story-url") || sid;
        if (url) {
          if (state.savedStories[url]) {
            delete state.savedStories[url];
          } else {
            state.savedStories[url] = {
              id: sid,
              url,
              title: story?.title || card?.querySelector("h3")?.textContent?.trim() || "",
              source: story?.source || "",
              section: story?.section || "business_tech",
              outline: story?.summary || "",
              savedAt: new Date().toISOString(),
            };
          }
          persistSavedMap(state.savedStories);
          if (state.savedOnly) renderAll();
          else applySavedAndReadClassesToDom();
        }
        return;
      }

      const bmArchBtn = ev.target.closest("[data-bookmark-archive]");
      if (bmArchBtn) {
        const url = bmArchBtn.getAttribute("data-bookmark-archive") || "";
        if (url) {
          if (state.savedStories[url]) {
            delete state.savedStories[url];
          } else {
            state.savedStories[url] = {
              id: url,
              url,
              title: bmArchBtn.getAttribute("data-arch-title") || "",
              source: bmArchBtn.getAttribute("data-arch-source") || "",
              section: bmArchBtn.getAttribute("data-arch-section") || "business_tech",
              outline: bmArchBtn.getAttribute("data-arch-outline") || "",
              savedAt: new Date().toISOString(),
            };
          }
          persistSavedMap(state.savedStories);
          if (state.savedOnly) renderAll();
          else applySavedAndReadClassesToDom();
        }
        return;
      }

      const storyLink = ev.target.closest("[data-story-link]");
      if (storyLink) {
        const sid = storyLink.getAttribute("data-story-link") || "";
        const href = storyLink.getAttribute("href") || "";
        markStoryReadByIdOrUrl(href, sid);
      }

      const archLink = ev.target.closest("[data-archive-link]");
      if (archLink) {
        const href = archLink.getAttribute("data-archive-link") || "";
        markStoryReadByIdOrUrl(href, "");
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
        refreshLatestNews({ silent: false, triggerCloud: true });
        return;
      }

      const focusMktBtn = ev.target.closest("[data-focus-market]");
      if (focusMktBtn) {
        const nextMkt = focusMktBtn.getAttribute("data-focus-market") === "morning" ? "morning" : "evening";
        state.focusMarket = nextMkt;
        renderFrontTicker(state.payload, state.focusMarket);
        return;
      }

      const perspToggle = ev.target.closest("[data-toggle-perspective]");
      if (perspToggle) {
        const sid = perspToggle.getAttribute("data-toggle-perspective");
        const bodyEl = document.getElementById(`persp-${sid}`);
        const lbl = perspToggle.querySelector("[data-toggle-label]");
        const willOpen = !state.expandedPerspectives.has(sid);
        if (willOpen) {
          state.expandedPerspectives.add(sid);
        } else {
          state.expandedPerspectives.delete(sid);
        }
        perspToggle.setAttribute("aria-expanded", willOpen ? "true" : "false");
        if (bodyEl) bodyEl.setAttribute("data-open", willOpen ? "true" : "false");
        if (lbl) lbl.textContent = willOpen ? "收合" : "展開";
        return;
      }

      const refreshQuotesBtn = ev.target.closest("[data-refresh-quotes]");
      if (refreshQuotesBtn) {
        refreshLiveMarketQuotes({ silent: false });
        return;
      }

      const tabBtn = ev.target.closest("[data-tab]");
      if (tabBtn) {
        state.savedOnly = false;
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
        if (nextScope === "tw") {
          state.heatmapSource = "tw_stocks";
          state.heatmapPinned = false;
        } else if (nextScope === "us") {
          state.heatmapSource = "AllUSA";
          state.heatmapPinned = false;
        }
        syncUrlState();
        renderAllMarketsTab(state.payload);
        return;
      }

      const heatmapBtn = ev.target.closest("[data-heatmap-source]");
      if (heatmapBtn) {
        state.heatmapSource = heatmapBtn.getAttribute("data-heatmap-source") || "tw_stocks";
        state.heatmapPinned = true;
        state.heatmapCollapsed = false;
        syncUrlState();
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
        const cardToggleBtn = document.querySelector(`button.factcheck-toggle[data-toggle-story="${sid}"]`);
        const label = cardToggleBtn?.querySelector("[data-toggle-label]");
        const willOpen = !state.expandedIds.has(sid);
        if (willOpen) {
          state.expandedIds.add(sid);
        } else {
          state.expandedIds.delete(sid);
        }
        if (cardToggleBtn) cardToggleBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
        if (drawer) drawer.setAttribute("data-open", willOpen ? "true" : "false");
        if (label) label.textContent = willOpen ? "收合" : "展開";
        return;
      }

      const resetBtn = ev.target.closest("[data-reset-filters]");
      if (resetBtn) {
        state.savedOnly = false;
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
      const tag = (document.activeElement?.tagName || "").toLowerCase();
      const inField = tag === "input" || tag === "textarea" || tag === "select";

      if (ev.key === "Escape") {
        if (closeAllModals()) {
          ev.preventDefault();
          return;
        }
        if (document.activeElement === input && input) {
          if (input.value) {
            input.value = "";
            state.query = "";
            syncUrlState();
            if (state.tab === "archive") renderArchive();
            else renderAll();
          }
          input.blur();
          return;
        }
        if (state.savedOnly) {
          state.savedOnly = false;
          renderAll();
        }
        return;
      }

      if (inField || ev.metaKey || ev.ctrlKey || ev.altKey) return;

      if (ev.key === "/" && input) {
        ev.preventDefault();
        input.focus();
        input.select();
        return;
      }

      if (ev.key === "?") {
        ev.preventDefault();
        const km = document.getElementById("kbd-modal");
        if (km) {
          km.hidden = !km.hidden;
          if (!km.hidden) km.querySelector("[data-close-modal]")?.focus();
        }
        return;
      }

      const tabKeys = { "1": "all", "2": "markets", "3": "business_tech", "4": "deep", "5": "archive" };
      if (tabKeys[ev.key]) {
        ev.preventDefault();
        state.savedOnly = false;
        state.kbdStoryIndex = -1;
        setTab(tabKeys[ev.key]);
        return;
      }

      if (ev.key === "j" || ev.key === "k") {
        const cards = Array.from(document.querySelectorAll("article[data-story-id]")).filter(
          (el) => el.offsetParent !== null
        );
        if (!cards.length) return;
        ev.preventDefault();
        document.querySelectorAll(".story-kbd-focus").forEach((el) => el.classList.remove("story-kbd-focus"));
        if (ev.key === "j") {
          state.kbdStoryIndex = Math.min(cards.length - 1, state.kbdStoryIndex + 1);
        } else {
          state.kbdStoryIndex = state.kbdStoryIndex <= 0 ? 0 : state.kbdStoryIndex - 1;
        }
        const active = cards[state.kbdStoryIndex];
        if (active) {
          active.classList.add("story-kbd-focus");
          active.scrollIntoView({ behavior: "smooth", block: "center" });
        }
        return;
      }

      if (ev.key === "o" || ev.key === "s") {
        const active = document.querySelector("article.story-kbd-focus[data-story-id]");
        if (!active) return;
        ev.preventDefault();
        if (ev.key === "o") {
          const link = active.querySelector("[data-story-link]");
          if (link && link.href) {
            markStoryReadByIdOrUrl(link.href, active.getAttribute("data-story-id") || "");
            window.open(link.href, "_blank", "noopener,noreferrer");
          }
        } else if (ev.key === "s") {
          active.querySelector("[data-bookmark-story], [data-bookmark-archive]")?.click();
        }
      }
    });

    const backTopBtns = document.querySelectorAll("[data-back-to-top]");
    const progressEl = document.getElementById("reading-progress");
    let scrollRaf = false;
    const syncScrollUi = () => {
      scrollRaf = false;
      const y = window.scrollY;
      if (backTopBtns.length) {
        const show = y > 420;
        backTopBtns.forEach((btn) => {
          btn.hidden = !show;
        });
      }
      if (progressEl) {
        const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const pct = Math.max(0, Math.min(100, (y / maxScroll) * 100));
        progressEl.style.inlineSize = `${pct.toFixed(1)}%`;
      }
    };
    window.addEventListener(
      "scroll",
      () => {
        if (!scrollRaf) {
          scrollRaf = true;
          window.requestAnimationFrame(syncScrollUi);
        }
      },
      { passive: true }
    );
    syncScrollUi();

    // 自訂即時熱圖 Tooltip（取代延遲的瀏覽器原生 title）
    const tooltipEl = document.getElementById("treemap-tooltip");
    if (tooltipEl) {
      const positionTip = (clientX, clientY) => {
        const rect = tooltipEl.getBoundingClientRect();
        const pad = 12;
        const left = Math.min(window.innerWidth - rect.width - pad, Math.max(pad, clientX + 14));
        const top =
          clientY + rect.height + 18 > window.innerHeight
            ? Math.max(pad, clientY - rect.height - 12)
            : clientY + 14;
        tooltipEl.style.left = `${left}px`;
        tooltipEl.style.top = `${top}px`;
      };
      const showNodeTip = (node, clientX, clientY) => {
        const name = node.getAttribute("data-tt-name") || "";
        const code = node.getAttribute("data-tt-code") || "";
        const price = node.getAttribute("data-tt-price") || "";
        const chg = node.getAttribute("data-tt-chg") || "";
        const cap = node.getAttribute("data-tt-cap") || "";
        tooltipEl.innerHTML = `<div class="treemap-tooltip__head">
          <span class="treemap-tooltip__name">${escapeHtml(name)}</span>
          <span class="treemap-tooltip__code">${escapeHtml(code)}</span>
        </div>
        <div class="treemap-tooltip__metrics">
          <span>現價 ${escapeHtml(price)}</span>
          <span>${escapeHtml(chg)}</span>
          ${cap ? `<span>市值 ${escapeHtml(cap)}</span>` : ""}
        </div>
        <div class="treemap-tooltip__hint">點擊開啟 TradingView 個股線圖 ↗</div>`;
        tooltipEl.hidden = false;
        positionTip(clientX, clientY);
      };
      const hideTip = () => {
        tooltipEl.hidden = true;
      };
      document.addEventListener("pointermove", (ev) => {
        const node = ev.target.closest(".tv-treemap-node");
        if (node) {
          showNodeTip(node, ev.clientX, ev.clientY);
        } else if (!tooltipEl.hidden) {
          hideTip();
        }
      });
      document.addEventListener("focusin", (ev) => {
        const node = ev.target.closest(".tv-treemap-node");
        if (node) {
          const r = node.getBoundingClientRect();
          showNodeTip(node, r.left + r.width / 2, r.top);
        }
      });
      document.addEventListener("focusout", (ev) => {
        if (ev.target.closest(".tv-treemap-node")) hideTip();
      });
      window.addEventListener("scroll", hideTip, { passive: true });
    }

    let resizeTimer = null;
    window.addEventListener(
      "resize",
      () => {
        if (state.tab !== "markets" || !state.payload || state.heatmapCollapsed) return;
        if (!state.heatmapSource.startsWith("tw_")) return;
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          refreshMarketsDomInPlace();
        }, 160);
      },
      { passive: true }
    );

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        updateFreshnessLabel();
        if (Date.now() - state.lastCheckedAt > 2 * 60 * 1000) {
          refreshLatestNews({ silent: true });
        } else {
          refreshLiveMarketQuotes({ silent: true });
        }
      }
    });

    setInterval(() => {
      updateFreshnessLabel();
      renderMarketSessionPills();
    }, 60 * 1000);
    setInterval(() => {
      if (document.visibilityState === "visible") {
        refreshLiveMarketQuotes({ silent: true });
      }
    }, 60 * 1000);
    setInterval(() => {
      if (document.visibilityState === "visible") {
        refreshLatestNews({ silent: true });
      }
    }, 5 * 60 * 1000);
  }

  async function loadNewsData() {
    if (state.tab === "archive") {
      loadArchiveData(false);
    }

    const ssrGeneratedAt = document.body?.dataset?.generatedAt || "";
    try {
      const resp = await fetch("./daily_news.json", { cache: "default" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const fresh = await resp.json();
      state.payload = fresh;
      state.lastCheckedAt = Date.now();
      const ssrMatchesDefault =
        Boolean(ssrGeneratedAt) &&
        fresh?.generatedAt === ssrGeneratedAt &&
        state.tab === "all" &&
        !state.query.trim() &&
        !state.marketsCollapsed;
      if (ssrMatchesDefault) {
        updateMasthead(fresh);
        renderFrontTicker(fresh, state.focusMarket);
        renderExecBriefing(fresh);
        applySavedAndReadClassesToDom();
        bindImageFallbacks();
      } else {
        renderAll();
      }
      refreshLiveMarketQuotes({ silent: true });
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

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator) || window.location.protocol === "file:") return;
    const doReg = () => navigator.serviceWorker.register("./sw.js").catch(() => {});
    if (document.readyState === "complete") {
      doReg();
    } else {
      window.addEventListener("load", doReg, { once: true });
    }
  }

  applyTheme(getEffectiveTheme(), false);
  renderMarketSessionPills();
  readUrlState();
  bindEvents();
  applySavedAndReadClassesToDom();
  loadNewsData();
  registerServiceWorker();
})();
