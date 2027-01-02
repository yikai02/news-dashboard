import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP_JS_PATH = path.join(REPO_ROOT, "public", "app.js");
const SW_JS_PATH = path.join(REPO_ROOT, "public", "sw.js");
const STYLES_CSS_PATH = path.join(REPO_ROOT, "public", "styles.css");
const TOKENS_CSS_PATH = path.join(REPO_ROOT, "public", "tokens.css");
const MANIFEST_PATH = path.join(REPO_ROOT, "public", "manifest.webmanifest");

function decodeEntities(str) {
  return String(str || "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseAttributes(raw) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(raw))) {
    const key = m[1];
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[key] = decodeEntities(val);
  }
  return attrs;
}

const VOID_TAGS = new Set(["img", "input", "br", "hr", "meta", "link", "line", "circle", "polyline", "polygon"]);

function parseHtmlInto(parent, html) {
  parent._children.length = 0;
  const stack = [parent];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(String(html || "")))) {
    if (m[0].startsWith("<!--")) continue;
    if (m[1]) {
      const closeTag = m[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === closeTag) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const attrs = parseAttributes(m[3] || "");
      const selfClose = Boolean(m[4]) || VOID_TAGS.has(tag);
      const child = createElement(tag, attrs);
      stack[stack.length - 1].appendChild(child);
      if (!selfClose) stack.push(child);
    } else if (m[5]) {
      stack[stack.length - 1]._text += decodeEntities(m[5]);
    }
  }
}

function splitOutsideBrackets(str, sepChar) {
  const parts = [];
  let cur = "";
  let bracketDepth = 0;
  let parenDepth = 0;
  let quote = "";
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      cur += ch;
      if (ch === quote && str[i - 1] !== "\\") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "[") {
      bracketDepth++;
      cur += ch;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      cur += ch;
    } else if (ch === "(") {
      parenDepth++;
      cur += ch;
    } else if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
    } else if (bracketDepth === 0 && parenDepth === 0 && (sepChar === " " ? /\s/.test(ch) : ch === sepChar)) {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function matchesSimpleSelector(el, sel) {
  const s = sel.trim();
  if (!s) return false;
  const commaParts = splitOutsideBrackets(s, ",");
  if (commaParts.length > 1) return commaParts.some((part) => matchesSimpleSelector(el, part));
  const spaceParts = splitOutsideBrackets(s, " ");
  if (spaceParts.length > 1) {
    if (!matchesSimpleSelector(el, spaceParts[spaceParts.length - 1])) return false;
    let cur = el.parentNode;
    let idx = spaceParts.length - 2;
    while (cur && idx >= 0) {
      if (matchesSimpleSelector(cur, spaceParts[idx])) idx--;
      cur = cur.parentNode;
    }
    return idx < 0;
  }
  let rest = s;
  const negMatches = [];
  rest = rest.replace(/:not\(([^)]+)\)/g, (_full, inner) => {
    negMatches.push(inner);
    return "";
  });
  const tagM = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
  if (tagM) {
    if (el.tagName !== tagM[0].toUpperCase()) return false;
    rest = rest.slice(tagM[0].length);
  }
  const idRe = /#([a-zA-Z0-9_-]+)/g;
  let im;
  while ((im = idRe.exec(rest))) {
    if (el.id !== im[1]) return false;
  }
  rest = rest.replace(idRe, "");
  const attrRe = /\[\s*([a-zA-Z0-9_:-]+)(?:\s*=\s*"([^"]*)"|\s*=\s*'([^']*)'|\s*=\s*([^\]]+))?\s*\]/g;
  let am;
  while ((am = attrRe.exec(rest))) {
    const k = am[1];
    const expected = am[2] ?? am[3] ?? am[4];
    const unescaped = expected !== undefined ? expected.replace(/\\(.)/g, "$1") : undefined;
    if (unescaped === undefined) {
      if (!el.hasAttribute(k)) return false;
    } else if (el.getAttribute(k) !== unescaped) {
      return false;
    }
  }
  rest = rest.replace(attrRe, "");
  const clsRe = /\.([a-zA-Z0-9_-]+)/g;
  let cm;
  while ((cm = clsRe.exec(rest))) {
    if (!el.classList.contains(cm[1])) return false;
  }
  for (const neg of negMatches) {
    if (matchesSimpleSelector(el, neg)) return false;
  }
  return true;
}

function createElement(tagName = "div", attrs = {}) {
  const attrMap = new Map();
  const classes = new Set();
  const listeners = new Map();
  const children = [];
  const dataset = {};
  let hidden = false;
  let inert = false;
  let textVal = "";

  const el = {
    tagName: tagName.toUpperCase(),
    parentNode: null,
    _children: children,
    _text: "",
    dataset,
    style: {},
    value: "",
    disabled: false,
    scrollCalls: [],
    focusCalls: 0,
    offsetParent: {},
    scrollWidth: 400,
    clientWidth: 200,
    scrollLeft: 0,
    open: false,
    get isConnected() {
      return true;
    },
    get id() {
      return attrMap.get("id") || "";
    },
    set id(v) {
      attrMap.set("id", String(v));
    },
    get href() {
      return attrMap.get("href") || "";
    },
    set href(v) {
      attrMap.set("href", String(v));
    },
    get hidden() {
      return hidden;
    },
    set hidden(v) {
      hidden = Boolean(v);
      if (hidden) attrMap.set("hidden", "");
      else attrMap.delete("hidden");
    },
    get inert() {
      return inert;
    },
    set inert(v) {
      inert = Boolean(v);
      if (inert) attrMap.set("inert", "");
      else attrMap.delete("inert");
    },
    get childElementCount() {
      return children.length;
    },
    get textContent() {
      if (children.length === 0) return el._text || textVal;
      return (el._text || "") + children.map((c) => c.textContent).join("");
    },
    set textContent(v) {
      children.length = 0;
      textVal = String(v ?? "");
      el._text = textVal;
    },
    get innerHTML() {
      return el._rawHtml || "";
    },
    set innerHTML(html) {
      el._rawHtml = String(html || "");
      el._text = "";
      textVal = "";
      parseHtmlInto(el, html);
    },
    classList: {
      add: (...c) => c.filter(Boolean).forEach((x) => classes.add(x)),
      remove: (...c) => c.filter(Boolean).forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) {
            classes.delete(c);
            return false;
          }
          classes.add(c);
          return true;
        }
        if (force) classes.add(c);
        else classes.delete(c);
        return Boolean(force);
      },
    },
    getAttribute: (k) => {
      if (k === "class") return Array.from(classes).join(" ");
      return attrMap.has(k) ? attrMap.get(k) : null;
    },
    setAttribute: (k, v) => {
      const s = String(v);
      if (k === "class") {
        classes.clear();
        s.split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
      } else if (k === "hidden") {
        hidden = true;
      } else if (k === "inert") {
        inert = true;
      } else if (k === "open") {
        el.open = true;
      }
      attrMap.set(k, s);
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = s;
      }
    },
    removeAttribute: (k) => {
      if (k === "hidden") hidden = false;
      if (k === "inert") inert = false;
      if (k === "open") el.open = false;
      attrMap.delete(k);
    },
    hasAttribute: (k) => attrMap.has(k),
    matches: (sel) => matchesSimpleSelector(el, sel),
    closest: (sel) => {
      let cur = el;
      while (cur) {
        if (matchesSimpleSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    appendChild: (ch) => {
      ch.parentNode = el;
      children.push(ch);
      return ch;
    },
    insertBefore: (ch, ref) => {
      ch.parentNode = el;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, ch);
      else children.push(ch);
      return ch;
    },
    remove: () => {
      if (!el.parentNode) return;
      const idx = el.parentNode._children.indexOf(el);
      if (idx >= 0) el.parentNode._children.splice(idx, 1);
      el.parentNode = null;
    },
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener: () => {},
    dispatchEvent: (ev) => {
      const fns = listeners.get(ev.type) || [];
      for (const fn of fns) fn(ev);
    },
    click: () => {
      if (el._onClickDispatch) el._onClickDispatch(el);
    },
    querySelectorAll: (sel) => {
      const out = [];
      const walk = (node) => {
        for (const ch of node._children) {
          if (matchesSimpleSelector(ch, sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return out;
    },
    querySelector: (sel) => el.querySelectorAll(sel)[0] || null,
    scrollIntoView: (opts) => el.scrollCalls.push(opts || {}),
    focus: () => {
      el.focusCalls += 1;
    },
    select: () => {},
    blur: () => {},
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 460, height: 140 }),
  };

  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function createSamplePayload() {
  return {
    schemaVersion: 1,
    siteName: "Kyle's News",
    generatedAt: "2027-01-02T14:00:55+08:00",
    updatedAt: "2027-01-02 14:00",
    date: "2027-01-02",
    weekday: "星期六",
    edition: { key: "live", label: "即時更新", name: "即時版", defaultMarket: "evening" },
    leadIds: ["slead1", "slead2"],
    dailyBriefing: {
      points: ["焦點主軸：輝達太空中心", "永續焦點：台灣碳費與綠電", "市場脈動：台股與美債"],
      targets: [
        { type: "story", id: "slead1" },
        { type: "story", id: "sesg1" },
        { type: "tab", tab: "markets" },
      ],
    },
    stories: [
      {
        id: "slead1",
        section: "business_tech",
        title: "輝達投資 Starcloud 太空資料中心 [獨家]",
        source: "鉅亨網 Anue",
        score: 95,
        mediaCount: 3,
        url: "https://example.com/news/lead1(v2)",
        publishedAt: "2027-01-02T03:09:04+08:00",
        summary: "Starcloud 獲准部署 8.8 萬顆衛星。",
        core_facts: [{ text: "獲准部署 8.8 萬顆衛星", metric: "8.8萬顆", confirmed_by: ["鉅亨網"] }],
        media_perspectives: [
          { media: "鉅亨網", angle: "算力", headline: "A", url: "https://example.com/a", focus: "F" },
          { media: "經濟日報", angle: "產業", headline: "B", url: "https://example.com/b", focus: "G" },
        ],
        sources: [{ media: "鉅亨網 Anue", headline: "A", url: "https://example.com/news/lead1(v2)" }],
      },
      {
        id: "slead2",
        section: "business_tech",
        title: "台積電資本支出破 800 億美元",
        source: "經濟日報",
        score: 90,
        mediaCount: 2,
        url: "https://example.com/news/lead2",
        publishedAt: "2027-01-02T08:00:00+08:00",
        summary: "先進製程需求暢旺。",
        core_facts: [{ text: "資本支出逾 800 億美元", metric: "800億美元", confirmed_by: ["經濟日報"] }],
        media_perspectives: [],
        sources: [{ media: "經濟日報", headline: "B", url: "https://example.com/news/lead2" }],
      },
      {
        id: "sesg1",
        section: "esg",
        title: "台灣碳費制度與 CBAM 接軌",
        source: "環境資訊中心",
        score: 86,
        mediaCount: 2,
        esgDimensions: ["E 氣候與減碳", "G 永續揭露與金融"],
        url: "https://example.com/news/esg1",
        publishedAt: "2027-01-02T09:00:00+08:00",
        summary: "環境部公布碳費費率與 CBAM 抵減細節。",
        core_facts: [{ text: "每噸 300 元", metric: "300元/噸", confirmed_by: ["環境資訊中心"] }],
        media_perspectives: [],
        sources: [{ media: "環境資訊中心", headline: "C", url: "https://example.com/news/esg1" }],
      },
      {
        id: "sesg2",
        section: "esg",
        title: "離岸風電儲能電網併網創新高",
        source: "EnergyTrend",
        score: 81,
        mediaCount: 1,
        esgDimensions: ["E 能源轉型與資源"],
        url: "https://example.com/news/esg2",
        publishedAt: "2027-01-02T07:00:00+08:00",
        summary: "離岸風電與儲能案場裝置容量突破 4GW。",
        core_facts: [],
        media_perspectives: [],
        sources: [{ media: "EnergyTrend", headline: "D", url: "https://example.com/news/esg2" }],
      },
      {
        id: "sdeep1",
        section: "deep",
        title: "淡海開發案專題深度調查",
        source: "報導者",
        score: 79,
        mediaCount: 1,
        url: "https://example.com/news/deep1",
        publishedAt: "2027-01-02T06:00:00+08:00",
        summary: "深入解析都市規劃與徵收爭議。",
        core_facts: [],
        media_perspectives: [],
        sources: [{ media: "報導者", headline: "E", url: "https://example.com/news/deep1" }],
      },
    ],
    macro_indicators: [
      {
        id: "us10y",
        label: "US 10Y 殖利率",
        symbol: "^TNX",
        cnbcSymbol: "US10Y",
        group: "macro",
        market: "us",
        unit: "%",
        digits: 3,
        category: "macro_rates",
        categoryLabel: "公債殖利率",
        value: 5.2,
        change: 0,
        changePct: 0,
        asOf: "2026-12-31",
        history: [5.0, 5.05, 5.1, 5.12, 5.15, 5.18, 5.2, 5.2, 5.2, 5.2],
      },
    ],
    edition_markets: {
      morning: {
        edition: "morning",
        title: "美股焦點行情",
        convention: "us",
        items: [
          {
            id: "sp500",
            label: "S&P 500",
            symbol: "^GSPC",
            cnbcSymbol: ".SPX",
            group: "index",
            market: "us",
            unit: "",
            digits: 2,
            category: "us_index",
            categoryLabel: "美股指數",
            value: 7265.61,
            change: -65.83,
            changePct: -0.9,
            asOf: "2026-12-31",
            history: [7300, 7310, 7290, 7265.61],
          },
        ],
      },
      evening: {
        edition: "evening",
        title: "台股焦點行情",
        convention: "tw",
        items: [
          {
            id: "twii",
            label: "加權指數",
            symbol: "^TWII",
            cnbcSymbol: ".TWII",
            group: "index",
            market: "tw",
            unit: "",
            digits: 2,
            category: "tw_index",
            categoryLabel: "台股大盤",
            value: 38835.27,
            change: -240.64,
            changePct: -0.62,
            asOf: "2026-12-31",
            history: [39000, 38900, 38835.27],
          },
          {
            id: "2330",
            label: "台積電",
            symbol: "2330.TW",
            cnbcSymbol: "2330-TW",
            group: "stock",
            market: "tw",
            unit: "元",
            digits: 0,
            category: "tw_tech",
            categoryLabel: "台股電子",
            marketCap: 55755e9,
            mktcapView: "55.755T",
            value: 2150,
            change: -25,
            changePct: -1.15,
            asOf: "2026-12-31",
            history: [2120, 2140, 2175, 2150],
          },
          {
            id: "6488",
            label: "環球晶",
            symbol: "6488.TWO",
            cnbcSymbol: "6488-TW",
            group: "stock",
            market: "tw",
            unit: "元",
            digits: 0,
            category: "tw_tech",
            categoryLabel: "台股電子",
            marketCap: 250e9,
            mktcapView: "250B",
            value: 520,
            change: 10,
            changePct: 1.96,
            asOf: "2026-12-31",
            history: [500, 505, 510, 520],
          },
        ],
      },
    },
    sourcesStatus: [
      { name: "經濟日報", section: "business_tech", ok: true, count: 12 },
      { name: "ESG News", section: "esg", ok: true, count: 5 },
    ],
  };
}

function createSampleArchiveShards() {
  return {
    index: {
      schemaVersion: 1,
      updatedAt: "2027-01-02 14:00",
      totalDays: 43,
      totalItems: 989,
      months: [
        { month: "2027-01", file: "2027-01.json", days: 2, items: 58, latestDate: "2027-01-02" },
        { month: "2026-12", file: "2026-12.json", days: 21, items: 537, latestDate: "2026-12-31" },
        { month: "2026-11", file: "2026-11.json", days: 20, items: 394, latestDate: "2026-11-30" },
      ],
    },
    "2027-01.json": {
      days: [
        {
          date: "2027-01-02",
          weekday: "星期六",
          items: [
            {
              id: "arch_jan_1",
              title: "台灣碳費 2027 上路 [焦點]",
              outline: "碳費徵收啟動",
              source: "鉅亨網",
              section: "esg",
              url: "https://example.com/arch/jan1(1)",
              score: 88,
              metrics: ["300元/噸", "48%減排"],
              esgDimensions: ["E 氣候與減碳"],
            },
            {
              id: "arch_jan_2",
              title: "AI 伺服器出貨創新高",
              outline: "供應鏈成長",
              source: "經濟日報",
              section: "business_tech",
              url: "https://example.com/arch/jan2",
              score: 85,
              metrics: ["年增 40%"],
            },
          ],
        },
        {
          date: "2027-01-01",
          weekday: "星期五",
          items: [
            {
              id: "arch_jan_3",
              title: "永續金融債券規模突破",
              outline: "綠色債券發行成長",
              source: "ESG News",
              section: "esg",
              url: "https://example.com/arch/jan3",
              score: 78,
              metrics: ["27.2億美元"],
              esgDimensions: ["G 永續揭露與金融"],
            },
          ],
        },
      ],
    },
    "2026-12.json": {
      days: [
        {
          date: "2026-12-30",
          weekday: "星期三",
          items: [
            {
              id: "arch_dec_1",
              title: "歐盟 CBAM 與碳邊境調整機制",
              outline: "碳關稅正式課徵",
              source: "FT Climate",
              section: "esg",
              url: "https://example.com/arch/dec1",
              score: 91,
              metrics: ["15%關稅"],
              esgDimensions: ["E 氣候與減碳"],
            },
          ],
        },
      ],
    },
    "2026-11.json": {
      days: [
        {
          date: "2026-11-28",
          weekday: "星期六",
          items: [
            {
              id: "arch_nov_1",
              title: "供應鏈勞工權益與公正轉型",
              outline: "強迫勞動審查加嚴",
              source: "ESG Today",
              section: "esg",
              url: "https://example.com/arch/nov1",
              score: 82,
              metrics: ["100家供應商"],
              esgDimensions: ["S 勞權與公正轉型"],
            },
          ],
        },
      ],
    },
  };
}

async function bootFrontendApp({
  search = "",
  payload = createSamplePayload(),
  archiveShards = createSampleArchiveShards(),
  cnbcFailAll = false,
  cnbcQuotes = null,
  offlineCacheHeader = false,
  cloudRefreshResponse = null,
  fakeNow = null,
  mobileViewport = true,
} = {}) {
  const code = fs.readFileSync(APP_JS_PATH, "utf8");
  const root = createElement("html");
  const body = createElement("body", { "data-generated-at": "old-ssr" });
  root.appendChild(body);
  body.innerHTML = `
    <meta id="meta-theme-color" name="theme-color" content="#F8F6F1" />
    <header class="masthead">
      <span id="masthead-issue"></span>
      <span id="masthead-date"></span>
      <span id="masthead-freshness"></span>
      <span id="market-session-pills"></span>
      <input id="news-search" type="search" />
      <div class="utility-actions">
        <button type="button" id="hide-read-btn" class="utility-btn" data-toggle-hide-read aria-pressed="false">隱藏已讀</button>
        <button type="button" id="saved-filter-btn" class="utility-btn" data-toggle-saved-view aria-pressed="false">☆ 收藏</button>
        <button type="button" id="toggle-markets-btn" class="utility-btn" data-toggle-markets aria-pressed="false">收合行情</button>
        <button type="button" id="refresh-news-btn" class="utility-btn" data-refresh-news>↻ 更新</button>
        <button type="button" id="theme-toggle" class="utility-btn" data-theme-toggle aria-pressed="false"><span data-theme-icon>☾</span><span data-theme-label>深色</span></button>
        <button type="button" id="kbd-help-btn" class="utility-btn" data-open-kbd-help>?</button>
      </div>
    </header>
    <div id="sticky-nav-bar" class="masthead__controls">
      <nav class="primary-tabs">
        <button type="button" class="filter-btn" data-tab="all" aria-pressed="true">全部總覽</button>
        <button type="button" class="filter-btn" data-tab="markets" aria-pressed="false">市場數據</button>
        <button type="button" class="filter-btn" data-tab="business_tech" aria-pressed="false">商業與科技</button>
        <button type="button" class="filter-btn" data-tab="esg" aria-pressed="false">ESG 與環境</button>
        <button type="button" class="filter-btn" data-tab="deep" aria-pressed="false">深度專題</button>
        <button type="button" class="filter-btn" data-tab="archive" aria-pressed="false">歷史歸檔</button>
      </nav>
      <button type="button" id="sticky-top-btn" data-back-to-top hidden aria-hidden="true">↑</button>
      <div id="reading-progress"></div>
    </div>
    <main id="main-content">
      <div id="sync-banner" class="sync-banner" hidden aria-hidden="true"></div>
      <section id="front-ticker-section" aria-hidden="false">
        <span id="front-ticker-status" hidden aria-hidden="true"></span>
        <button type="button" class="ticker-mode-btn" data-focus-market="evening" aria-pressed="true">台股</button>
        <button type="button" class="ticker-mode-btn" data-focus-market="morning" aria-pressed="false">美股</button>
        <div id="front-ticker-rail" class="front-ticker-rail"></div>
      </section>
      <section id="exec-briefing-section"><ol id="exec-briefing-list"></ol></section>
      <section id="search-market-matches" hidden aria-hidden="true"></section>
      <section id="saved-banner" hidden aria-hidden="true"></section>
      <section id="all-markets-section" hidden aria-hidden="true"></section>
      <section id="error-state" hidden aria-hidden="true"><p data-error-msg></p></section>
      <section id="empty-state" hidden aria-hidden="true"><h3></h3><p></p><button type="button" data-reset-filters>重設</button></section>
      <section id="lead-section"><h2 id="lead-heading">今日焦點頭條</h2><div id="lead-stories-container"></div></section>
      <section id="biz-section"><div id="biz-stories-container"></div></section>
      <section id="esg-section"><div id="esg-stories-container"></div></section>
      <section id="deep-section"><div id="deep-stories-container"></div></section>
      <section id="pure-grid-section" hidden aria-hidden="true">
        <h2 id="pure-grid-heading"></h2>
        <p id="pure-grid-desc"></p>
        <div id="esg-research-toolbar" hidden aria-hidden="true">
          <button type="button" class="archive-sec-btn" data-esg-pillar="all" aria-pressed="true">全部構面</button>
          <button type="button" class="archive-sec-btn" data-esg-pillar="E 氣候與減碳" aria-pressed="false">E 氣候與減碳</button>
          <button type="button" class="archive-sec-btn" data-esg-pillar="E 能源轉型與資源" aria-pressed="false">E 能源轉型與資源</button>
          <button type="button" class="archive-sec-btn" data-esg-pillar="S 勞權與公正轉型" aria-pressed="false">S 勞權與公正轉型</button>
          <button type="button" class="archive-sec-btn" data-esg-pillar="G 永續揭露與金融" aria-pressed="false">G 永續揭露與金融</button>
          <button type="button" class="utility-btn" data-export-research="csv" data-export-scope="esg">↓ 匯出 CSV</button>
          <button type="button" class="utility-btn" data-export-research="md" data-export-scope="esg">↓ 匯出 Markdown</button>
        </div>
        <div id="pure-grid-container"></div>
      </section>
      <section id="archive-section" hidden aria-hidden="true">
        <select id="archive-month-filter"><option value="all">全部月份</option></select>
        <button type="button" class="archive-sec-btn" data-archive-section="all" aria-pressed="true">全部領域</button>
        <button type="button" class="archive-sec-btn" data-archive-section="business_tech" aria-pressed="false">商業與科技</button>
        <button type="button" class="archive-sec-btn" data-archive-section="esg" aria-pressed="false">ESG 與環境</button>
        <button type="button" class="archive-sec-btn" data-archive-section="deep" aria-pressed="false">深度專題</button>
        <p id="archive-stats"></p>
        <button type="button" id="archive-expand-btn" data-archive-expand-all>展開全部日期</button>
        <button type="button" class="utility-btn" data-export-research="csv" data-export-scope="archive">↓ 匯出 CSV</button>
        <button type="button" class="utility-btn" data-export-research="md" data-export-scope="archive">↓ 匯出 Markdown</button>
        <div id="archive-esg-toolbar" hidden aria-hidden="true">
          <button type="button" class="archive-sec-btn" data-esg-pillar="all" aria-pressed="true">全部構面</button>
          <button type="button" class="archive-sec-btn" data-esg-pillar="E 氣候與減碳" aria-pressed="false">E 氣候與減碳</button>
          <button type="button" class="archive-sec-btn" data-esg-pillar="E 能源轉型與資源" aria-pressed="false">E 能源轉型與資源</button>
          <button type="button" class="archive-sec-btn" data-esg-pillar="S 勞權與公正轉型" aria-pressed="false">S 勞權與公正轉型</button>
          <button type="button" class="archive-sec-btn" data-esg-pillar="G 永續揭露與金融" aria-pressed="false">G 永續揭露與金融</button>
        </div>
        <div id="archive-container"></div>
      </section>
    </main>
    <footer>
      <p id="masthead-stats"></p>
      <details id="source-diagnostics-details"><summary>來源診斷</summary><ul id="source-status-list"></ul></details>
    </footer>
    <div id="treemap-tooltip" hidden aria-hidden="true"></div>
    <div id="quote-modal" class="editorial-modal" hidden aria-hidden="true"><div id="quote-modal-body"></div></div>
    <div id="kbd-modal" class="editorial-modal" hidden aria-hidden="true"><button type="button" data-close-modal>✕</button><dl class="kbd-list"></dl></div>
    <div id="toast-region" class="toast-region" role="status" aria-live="polite" hidden aria-hidden="true"></div>
  `;

  const docListeners = new Map();
  const winListeners = new Map();
  const storage = new Map();
  const fetchLog = [];
  const downloads = [];
  const copiedTexts = [];
  const openedUrls = [];

  const mockDocument = {
    readyState: "complete",
    visibilityState: "visible",
    title: "",
    activeElement: null,
    documentElement: root,
    body,
    getElementById: (id) => root.querySelector(`#${id}`),
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    createElement: (tag) => {
      const el = createElement(tag);
      if (tag === "a") {
        el.click = () => {
          downloads.push({ filename: el.download, href: el.href });
        };
      }
      return el;
    },
  };

  const blobContents = new Map();
  let blobSeq = 0;
  class MockBlob {
    constructor(parts, opts) {
      this.content = parts.join("");
      this.type = opts?.type || "";
    }
  }
  const MockURL = class extends URL {
    static createObjectURL(blob) {
      const id = `blob:mock-${++blobSeq}`;
      blobContents.set(id, blob.content);
      return id;
    }
    static revokeObjectURL() {}
  };

  const BaseDate = Date;
  const FakeDate = fakeNow
    ? class extends BaseDate {
        constructor(...args) {
          if (args.length === 0) super(fakeNow);
          else super(...args);
        }
        static now() {
          return new BaseDate(fakeNow).getTime();
        }
      }
    : BaseDate;

  const locationObj = {
    href: `https://yikai02.github.io/news-dashboard/${search}`,
    search,
    protocol: "https:",
    origin: "https://yikai02.github.io",
    pathname: "/news-dashboard/",
  };

  const sandbox = {
    __KYLES_ENABLE_TEST_API__: true,
    console,
    URL: MockURL,
    URLSearchParams,
    Blob: MockBlob,
    AbortController,
    DOMException,
    Date: FakeDate,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    JSON,
    Promise,
    Error,
    Intl,
    encodeURIComponent,
    decodeURIComponent,
    CSS: { escape: (s) => String(s).replace(/([^a-zA-Z0-9_-])/g, "\\$1") },
    document: mockDocument,
    location: locationObj,
    navigator: {
      onLine: true,
      clipboard: {
        writeText: async (txt) => {
          copiedTexts.push(txt);
        },
      },
    },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    history: {
      replaceState: (_s, _t, nextUrl) => {
        const u = new URL(String(nextUrl), "https://yikai02.github.io/news-dashboard/");
        locationObj.href = u.toString();
        locationObj.search = u.search;
      },
    },
    scrollTo: () => {},
    open: (url) => openedUrls.push(url),
    innerWidth: mobileViewport ? 390 : 1280,
    innerHeight: 844,
    scrollY: 0,
    matchMedia: (q) => ({
      matches: q.includes("max-width: 64rem") ? mobileViewport : false,
      addEventListener: () => {},
    }),
    fetch: async (url, _opts) => {
      const u = String(url);
      fetchLog.push(u);
      if (u.includes("daily_news.json")) {
        const hdrs = new Headers();
        if (offlineCacheHeader) hdrs.set("X-Kyles-Offline-Cache", "1");
        return { ok: true, status: 200, headers: hdrs, json: async () => payload };
      }
      if (u.includes("archive/index.json")) {
        if (!archiveShards?.index) return { ok: false, status: 503, headers: new Headers(), json: async () => ({}) };
        return { ok: true, status: 200, headers: new Headers(), json: async () => archiveShards.index };
      }
      const shardM = u.match(/archive\/(\d{4}-\d{2}\.json)/);
      if (shardM && archiveShards?.[shardM[1]]) {
        await new Promise((r) => setTimeout(r, 10));
        return { ok: true, status: 200, headers: new Headers(), json: async () => archiveShards[shardM[1]] };
      }
      if (u.includes("quote.cnbc.com")) {
        if (cnbcFailAll) throw new Error("CNBC network error");
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ FormattedQuoteResult: { FormattedQuote: cnbcQuotes || [] } }),
        };
      }
      if (u.includes("/api/refresh")) {
        if (cloudRefreshResponse) return cloudRefreshResponse;
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: "cooldown", message: "冷卻中，請於 8 分鐘後再試" }) };
      }
      return { ok: false, status: 404, headers: new Headers(), json: async () => ({}) };
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => fn(),
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = (ev, fn) => {
    if (!winListeners.has(ev)) winListeners.set(ev, []);
    winListeners.get(ev).push(fn);
  };

  vm.runInNewContext(code, sandbox, { filename: "public/app.js" });
  await new Promise((r) => setTimeout(r, 40));

  const dispatchClick = (el) => {
    const handlers = docListeners.get("click") || [];
    for (const fn of handlers) {
      fn({ target: el, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, preventDefault() {}, stopPropagation() {} });
    }
  };
  const dispatchKeydown = (key, extra = {}) => {
    const handlers = docListeners.get("keydown") || [];
    for (const fn of handlers) {
      fn({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, preventDefault() {}, ...extra });
    }
  };

  return {
    document: mockDocument,
    api: sandbox.__KYLES_TEST_API__,
    fetchLog,
    downloads,
    blobContents,
    copiedTexts,
    openedUrls,
    dispatchClick,
    dispatchKeydown,
    storage,
  };
}

// ── P0-1: Archive ESG pillar click must NOT throw ReferenceError: nextVal ──
test("P0-1: clicking ESG pillar in Archive does not throw ReferenceError and loads all months", async () => {
  const ctx = await bootFrontendApp();
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="archive"]'));
  await new Promise((r) => setTimeout(r, 40));
  ctx.dispatchClick(ctx.document.querySelector('[data-archive-section="esg"]'));
  await new Promise((r) => setTimeout(r, 40));

  const archEsgBtn = ctx.document.querySelector('#archive-esg-toolbar [data-esg-pillar="E 氣候與減碳"]');
  assert.doesNotThrow(() => {
    ctx.dispatchClick(archEsgBtn);
  });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(ctx.api.state.esgPillar, "E 氣候與減碳");
  assert.ok(ctx.fetchLog.some((u) => u.includes("2026-12.json")), "Should have loaded older months");
});

// ── P0-2: setRegionVisible syncs BOTH hidden and aria-hidden everywhere ──
test("P0-2: visible sections and #kbd-modal never retain stale aria-hidden='true'", async () => {
  const ctx = await bootFrontendApp();
  // Switch away and back to trigger syncTabVisibility(false) -> renderAll(true)
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="markets"]'));
  assert.equal(ctx.document.getElementById("all-markets-section").hidden, false);
  assert.equal(ctx.document.getElementById("all-markets-section").getAttribute("aria-hidden"), "false");

  ctx.dispatchClick(ctx.document.querySelector('[data-tab="all"]'));
  for (const id of ["lead-section", "esg-section", "deep-section", "front-ticker-section", "exec-briefing-section"]) {
    const el = ctx.document.getElementById(id);
    if (!el.hidden) {
      assert.equal(el.getAttribute("aria-hidden"), "false", `#${id} is visible but has stale aria-hidden`);
    }
  }

  // Open #kbd-modal via button and verify aria-hidden="false" + body.modal-open
  ctx.dispatchClick(ctx.document.getElementById("kbd-help-btn"));
  const km = ctx.document.getElementById("kbd-modal");
  assert.equal(km.hidden, false);
  assert.equal(km.getAttribute("aria-hidden"), "false");
  assert.equal(ctx.document.body.classList.contains("modal-open"), true);
  ctx.dispatchKeydown("Escape");
  assert.equal(km.hidden, true);
  assert.equal(km.getAttribute("aria-hidden"), "true");
  assert.equal(ctx.document.body.classList.contains("modal-open"), false);

  // Source static guard: no raw .hidden = outside setRegionVisible
  const src = fs.readFileSync(APP_JS_PATH, "utf8");
  const rawHiddenMatches = src.match(/\.\bhidden\s*=\s*(?:true|false|!|Boolean)/g) || [];
  assert.equal(rawHiddenMatches.length, 1, `Expected only setRegionVisible to assign .hidden, found ${rawHiddenMatches.length}`);
});

// ── P0-3: Collapsed drawers carry inert + aria-hidden="true" and sync score aria-expanded ──
test("P0-3: collapsed .factcheck-drawer and mobile .perspective-panel__body toggle inert, aria-hidden, and aria-expanded", async () => {
  const ctx = await bootFrontendApp({ mobileViewport: true });
  const leadCard = ctx.document.querySelector('article[data-story-id="slead1"]');
  const drawer = leadCard.querySelector(".factcheck-drawer");
  const scoreBtn = leadCard.querySelector(".story-meta__score");
  const perspBody = leadCard.querySelector(".perspective-panel__body");

  assert.equal(drawer.getAttribute("data-open"), "false");
  assert.equal(drawer.getAttribute("aria-hidden"), "true");
  assert.equal(drawer.hasAttribute("inert"), true);
  assert.equal(scoreBtn.getAttribute("aria-expanded"), "false");
  assert.equal(perspBody.getAttribute("aria-hidden"), "true");
  assert.equal(perspBody.hasAttribute("inert"), true);

  // Toggle factcheck open
  ctx.dispatchClick(scoreBtn);
  assert.equal(drawer.getAttribute("data-open"), "true");
  assert.equal(drawer.getAttribute("aria-hidden"), "false");
  assert.equal(drawer.hasAttribute("inert"), false);
  assert.equal(scoreBtn.getAttribute("aria-expanded"), "true");

  // Toggle back closed
  ctx.dispatchClick(scoreBtn);
  assert.equal(drawer.getAttribute("aria-hidden"), "true");
  assert.equal(drawer.hasAttribute("inert"), true);
  assert.equal(scoreBtn.getAttribute("aria-expanded"), "false");
});

// ── P1: Archive honest totals, load-older-months button, dedup, no news_archive.json 404, query-aware ESG counts ──
test("P1 Archive: honest stats from archiveIndex, load-older-months button, per-month dedup, no dead news_archive.json", async () => {
  const ctx = await bootFrontendApp();
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="archive"]'));
  await new Promise((r) => setTimeout(r, 40));

  const stats = ctx.document.getElementById("archive-stats").textContent;
  assert.match(stats, /已載入 2 天/, `Expected loaded day count, got: ${stats}`);
  assert.match(stats, /43 天/, `Expected honest archiveIndex totalDays=43, got: ${stats}`);
  assert.match(stats, /989 則/, `Expected honest archiveIndex totalItems=989, got: ${stats}`);

  const loadMoreBtn = ctx.document.querySelector("[data-load-older-months]");
  assert.ok(loadMoreBtn, "Should render explicit '載入較早月份' button when older shards unloaded");
  assert.ok(!/\d/.test(loadMoreBtn.textContent), "Button must follow zero-count rule (no digits)");

  // Concurrent ensureArchiveMonthsLoaded calls deduplicate per-month fetch
  const beforeDecCount = ctx.fetchLog.filter((u) => u.includes("2026-12.json")).length;
  await Promise.all([
    ctx.api.ensureArchiveMonthsLoaded(["2026-12"], false),
    ctx.api.ensureArchiveMonthsLoaded(["2026-12"], false),
  ]);
  const afterDecCount = ctx.fetchLog.filter((u) => u.includes("2026-12.json")).length;
  assert.equal(afterDecCount - beforeDecCount, 1, "Concurrent calls for same month must deduplicate to 1 fetch");

  // Dead news_archive.json fallback must be removed
  const src = fs.readFileSync(APP_JS_PATH, "utf8");
  assert.ok(!src.includes("news_archive.json"), "Dead ./news_archive.json fallback must be removed");
});

test("P1 Archive: syncEsgPillarButtons reflects state.query filter", async () => {
  const ctx = await bootFrontendApp();
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="esg"]'));
  ctx.api.state.query = "離岸風電";
  ctx.api.renderAll();
  const climateBtn = ctx.document.querySelector('#esg-research-toolbar [data-esg-pillar="E 氣候與減碳"]');
  const energyBtn = ctx.document.querySelector('#esg-research-toolbar [data-esg-pillar="E 能源轉型與資源"]');
  assert.equal(climateBtn.textContent, "E 氣候與減碳 (0)");
  assert.equal(energyBtn.textContent, "E 能源轉型與資源 (1)");
});

// ── P1: Export YAML/Markdown escaping & archived bookmark metadata preservation ──
test("P1 Export: escapes YAML quotes, Markdown brackets/parens, and preserves archived bookmark metrics", async () => {
  const ctx = await bootFrontendApp();
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="archive"]'));
  await new Promise((r) => setTimeout(r, 40));

  // Bookmark an archive item and verify metadata preserved
  const bmArchBtn = ctx.document.querySelector('[data-bookmark-archive="https://example.com/arch/jan1(1)"]');
  assert.ok(bmArchBtn);
  ctx.dispatchClick(bmArchBtn);
  const savedItem = ctx.api.state.savedStories["https://example.com/arch/jan1(1)"];
  assert.ok(savedItem);
  assert.deepEqual(savedItem.metrics, ["300元/噸", "48%減排"]);
  assert.deepEqual(savedItem.esgDimensions, ["E 氣候與減碳"]);
  assert.equal(savedItem.date, "2027-01-02");
  assert.equal(String(savedItem.score), "88");

  // Export Markdown with quotes in query
  ctx.api.state.query = '碳費 "CBAM"';
  await ctx.api.exportResearchDataset("md", "saved");
  assert.equal(ctx.downloads.length, 1);
  const md = ctx.blobContents.get(ctx.downloads[0].href);
  assert.match(md, /query: "碳費 \\"CBAM\\""/, "YAML frontmatter must escape double quotes");
  assert.match(md, /\\\[焦點\\\]/, "Markdown link text must escape square brackets");
  assert.match(md, /jan1%281%29/, "Markdown URL must escape parentheses");
});

// ── P1: Market heatmap data-quote-id, .TWO -> TPEX-, CNBC false success guard, pre-open label, flat chart color ──
test("P1 Markets: TW treemap/mobile tiles have data-quote-id, .TWO maps to TPEX-, flat sparkline uses neutral color", async () => {
  const ctx = await bootFrontendApp();
  assert.equal(
    ctx.api.buildTradingViewSymbolUrl({ market: "tw", symbol: "6488.TWO" }),
    "https://tw.tradingview.com/symbols/TPEX-6488/"
  );
  assert.equal(
    ctx.api.buildTradingViewSymbolUrl({ market: "tw", symbol: "2330.TW" }),
    "https://tw.tradingview.com/symbols/TWSE-2330/"
  );

  ctx.dispatchClick(ctx.document.querySelector('[data-tab="markets"]'));
  const treemapNode = ctx.document.querySelector('.tv-treemap-node[data-quote-id="6488"]');
  const mobileTile = ctx.document.querySelector('.tw-mobile-tile[data-quote-id="6488"]');
  assert.ok(treemapNode, "TW treemap node must carry data-quote-id");
  assert.ok(mobileTile, "TW mobile tile must carry data-quote-id");
  assert.equal(treemapNode.getAttribute("data-tt-code"), "6488", ".TWO suffix must be stripped cleanly");

  // Flat 0% change chart must NOT use up/down color and must use dynamic pts.length
  const chart = ctx.api.buildLargeChartSvg([5.0, 5.1, 5.2, 5.2, 5.2], "flat", "us");
  assert.match(chart.svg, /var\(--color-muted\)|var\(--color-ink-2\)/);
  assert.match(chart.svg, /近 5 交易日/);
  assert.ok(!chart.svg.includes("近期 15 筆"));
});

test("P1 Markets: CNBC polling does NOT show '✓ 已同步' when all chunks fail", async () => {
  const ctx = await bootFrontendApp({ cnbcFailAll: true });
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="markets"]'));
  const btn = ctx.document.querySelector("[data-refresh-quotes]");
  assert.ok(btn);
  const ok = await ctx.api.refreshLiveMarketQuotes({ silent: false });
  assert.equal(ok, false);
  assert.ok(!btn.textContent.includes("✓ 已同步"), `Must not falsely claim synced on failure, got: ${btn.textContent}`);
});

test("P1 Markets: weekday 08:30 TPE pre-open shows '開盤前・前日收盤' and dark theme sets #0A0C10", async () => {
  // 2027-01-04 is Monday; 00:30Z = 08:30 TPE (weekday pre-open)
  const ctx = await bootFrontendApp({ fakeNow: "2027-01-04T00:30:00Z" });
  const badge = ctx.document.getElementById("front-ticker-status");
  assert.equal(badge.hidden, false);
  assert.match(badge.textContent, /開盤前・前日收盤/);
  assert.ok(!badge.textContent.includes("休市中"));

  // Dark theme meta-theme-color must be #0A0C10
  ctx.dispatchClick(ctx.document.getElementById("theme-toggle"));
  assert.equal(ctx.document.getElementById("meta-theme-color").getAttribute("content"), "#0A0C10");
});

// ── P1: Service Worker v7 SWR offline safety & 2.5s Lie-Fi timeout ──
test("P1 SW v7: SWR offline rejection never resolves undefined, and Lie-Fi hangs resolve cached HTML/JSON within 2.5s", async () => {
  const swCode = fs.readFileSync(SW_JS_PATH, "utf8");
  const listeners = new Map();
  const cacheStore = new Map();
  cacheStore.set(
    "https://yikai02.github.io/news-dashboard/daily_news.json",
    new Response(JSON.stringify({ ok: true, cached: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })
  );

  const mockCache = {
    match: async (req) => {
      const k = typeof req === "string" ? req : req.url;
      return cacheStore.get(k) || undefined;
    },
    put: async (req, resp) => {
      const k = typeof req === "string" ? req : req.url;
      cacheStore.set(k, resp);
    },
    keys: async () => [],
    delete: async () => true,
  };

  let fetchBehavior = () => Promise.reject(new TypeError("offline"));
  const waitUntilPromises = [];

  const swSandbox = {
    URL,
    Request,
    Response,
    Headers,
    AbortController,
    Promise,
    setTimeout,
    clearTimeout,
    caches: {
      open: async () => mockCache,
      keys: async () => [],
      delete: async () => true,
    },
    fetch: (req, opts) => fetchBehavior(req, opts),
    self: {
      location: { origin: "https://yikai02.github.io", href: "https://yikai02.github.io/news-dashboard/sw.js" },
      addEventListener: (ev, fn) => listeners.set(ev, fn),
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => Promise.resolve() },
    },
  };
  swSandbox.globalThis = swSandbox;
  vm.runInNewContext(swCode, swSandbox, { filename: "public/sw.js" });
  const fetchHandler = listeners.get("fetch");
  assert.ok(fetchHandler);

  // 1. SWR unversioned static asset when cache empty & offline -> must resolve to a Response (not undefined!)
  fetchBehavior = () => Promise.reject(new TypeError("offline"));
  let swrPromise;
  fetchHandler({
    request: new Request("https://yikai02.github.io/news-dashboard/icons/missing.png", { method: "GET" }),
    respondWith: (p) => {
      swrPromise = p;
    },
    waitUntil: (p) => waitUntilPromises.push(p),
  });
  const swrResp = await swrPromise;
  assert.ok(swrResp instanceof Response, "SWR offline fallback must resolve to a valid Response instance, never undefined");

  // 2. Hanging Lie-Fi fetch on cached daily_news.json -> must fall back within ~2.5s and mark X-Kyles-Offline-Cache
  fetchBehavior = (_req, opts) =>
    new Promise((_resolve, reject) => {
      if (opts?.signal) {
        opts.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }
    });
  const start = Date.now();
  let jsonPromise;
  fetchHandler({
    request: new Request("https://yikai02.github.io/news-dashboard/daily_news.json", { method: "GET" }),
    respondWith: (p) => {
      jsonPromise = p;
    },
    waitUntil: (p) => waitUntilPromises.push(p),
  });
  const jsonResp = await jsonPromise;
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 3500, `Lie-Fi timeout should fall back within ~2.5s, took ${elapsed}ms`);
  assert.equal(jsonResp.status, 200);
  assert.equal(jsonResp.headers.get("X-Kyles-Offline-Cache"), "1");
  const body = await jsonResp.json();
  assert.equal(body.cached, true);
});

// ── Wave 2 A1 + B1 + B2 + B3 ──
test("Wave 2 A1: 30s briefing renders interactive jump buttons for story and markets tab", async () => {
  const ctx = await bootFrontendApp();
  const storyBtn = ctx.document.querySelector('[data-briefing-story="sesg1"]');
  const tabBtn = ctx.document.querySelector('[data-briefing-tab="markets"]');
  assert.ok(storyBtn, "30s briefing must render clickable story jump button");
  assert.ok(tabBtn, "30s briefing must render clickable tab jump button");

  ctx.dispatchClick(storyBtn);
  const esgCard = ctx.document.querySelector('article[data-story-id="sesg1"]');
  assert.equal(esgCard.scrollCalls.length, 1);
  assert.equal(esgCard.classList.contains("story-kbd-focus"), true);

  ctx.dispatchClick(tabBtn);
  assert.equal(ctx.api.state.tab, "markets");
});

test("Wave 2 B1: clickable .esg-pillar jumps to ESG tab locked to pillar, and .cite-btn copies formatted citation", async () => {
  const ctx = await bootFrontendApp();
  const pillarBtn = ctx.document.querySelector('.esg-pillar[data-jump-esg-pillar="E 氣候與減碳"]');
  assert.ok(pillarBtn, "Story card must render clickable .esg-pillar button");

  const citeBtn = ctx.document.querySelector('.cite-btn[data-copy-cite="slead1"]');
  assert.ok(citeBtn, "Story card must render .cite-btn");
  ctx.dispatchClick(citeBtn);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ctx.copiedTexts.length, 1);
  assert.match(ctx.copiedTexts[0], /鉅亨網 Anue \(2027-01-02\)\. 輝達投資 Starcloud 太空資料中心 \[獨家\]\. \[8\.8萬顆\]\. https:\/\/example\.com\/news\/lead1\(v2\)/);

  ctx.dispatchClick(pillarBtn);
  assert.equal(ctx.api.state.tab, "esg");
  assert.equal(ctx.api.state.esgPillar, "E 氣候與減碳");

  // Archive items show inline score & metric chips
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="archive"]'));
  await new Promise((r) => setTimeout(r, 40));
  const archHtml = ctx.document.getElementById("archive-container").innerHTML;
  assert.match(archHtml, /archive-item__score/);
  assert.match(archHtml, /archive-metric-chip/);
  assert.match(archHtml, /300元\/噸/);
});

test("Wave 2 B2: Hide-Read toggle (zero numbers!), saved search filter, undo-bookmark toast, archive is-read, kbd e/h", async () => {
  const ctx = await bootFrontendApp();
  const hideBtn = ctx.document.getElementById("hide-read-btn");
  assert.equal(hideBtn.textContent, "隱藏已讀", "Must be pure text with zero counts");
  assert.ok(!/\d/.test(hideBtn.textContent));

  // Mark lead1 read and toggle hide-read
  ctx.api.markStoryReadByIdOrUrl("https://example.com/news/lead1(v2)", "slead1");
  ctx.dispatchClick(hideBtn);
  assert.equal(ctx.api.state.hideRead, true);
  assert.equal(hideBtn.getAttribute("aria-pressed"), "true");
  assert.equal(hideBtn.textContent, "隱藏已讀", "Active state must still have zero counts");
  assert.equal(ctx.document.querySelector('article[data-story-id="slead1"]'), null, "Read story must be hidden");

  // Toggle back off via keyboard shortcut 'h'
  ctx.dispatchKeydown("h");
  assert.equal(ctx.api.state.hideRead, false);

  // Bookmark lead1, then unbookmark -> 4s Undo Toast restores it
  const bmBtn = ctx.document.querySelector('[data-bookmark-story="slead1"]');
  ctx.dispatchClick(bmBtn);
  assert.ok(ctx.api.state.savedStories["https://example.com/news/lead1(v2)"]);

  // Saved view keyword filtering
  ctx.dispatchClick(ctx.document.getElementById("saved-filter-btn"));
  ctx.api.state.query = "不存在關鍵字";
  ctx.api.renderAll();
  assert.equal(ctx.document.getElementById("empty-state").hidden, false);
  ctx.api.state.query = "Starcloud";
  ctx.api.renderAll();
  assert.ok(ctx.document.querySelector('#pure-grid-container article[data-story-id="slead1"]'));

  // Unbookmark -> Undo toast appears -> clicking Undo restores bookmark
  ctx.dispatchClick(ctx.document.querySelector('#pure-grid-container [data-bookmark-story="slead1"]'));
  assert.equal(ctx.api.state.savedStories["https://example.com/news/lead1(v2)"], undefined);
  const toast = ctx.document.getElementById("toast-region");
  assert.equal(toast.hidden, false);
  assert.match(toast.textContent, /已移出收藏/);
  const undoBtn = toast.querySelector("[data-toast-action]");
  assert.ok(undoBtn);
  ctx.dispatchClick(undoBtn);
  assert.ok(ctx.api.state.savedStories["https://example.com/news/lead1(v2)"], "Undo must restore removed bookmark");

  // markStoryReadByIdOrUrl updates archive li[data-archive-url] immediately
  ctx.api.state.query = "";
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="archive"]'));
  await new Promise((r) => setTimeout(r, 40));
  const archLi = ctx.document.querySelector('li[data-archive-url="https://example.com/arch/jan2"]');
  assert.ok(archLi);
  ctx.api.markStoryReadByIdOrUrl("https://example.com/arch/jan2", "");
  assert.equal(archLi.classList.contains("is-read"), true);

  // Keyboard navigation j/e/o on archive items + Esc clears unfocused search
  ctx.dispatchKeydown("j");
  const focusedArch = ctx.document.querySelector("li.archive-item.story-kbd-focus");
  assert.ok(focusedArch, "j key must focus archive item");
  ctx.dispatchKeydown("o");
  assert.ok(ctx.openedUrls.length > 0, "o key must open archive item link");

  ctx.api.state.query = "測試字詞";
  ctx.dispatchKeydown("Escape");
  assert.equal(ctx.api.state.query, "", "Esc must clear unfocused non-empty search query");
});

test("Wave 1 & 2 Extra: closed-market banner never overwrites cooldown/error, zero counts rule, TV theme guard, colophon auto-open", async () => {
  // Saturday closed market with manual refresh cooldown response -> cooldown message must NOT be overwritten
  const ctx = await bootFrontendApp({
    fakeNow: "2027-01-02T06:00:00Z",
    cloudRefreshResponse: {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ status: "cooldown", message: "冷卻中：請於 6 分鐘後重試", retryAfterSec: 360 }),
    },
  });
  await ctx.api.refreshLatestNews({ silent: false, triggerCloud: true });
  const syncBanner = ctx.document.getElementById("sync-banner");
  assert.equal(syncBanner.hidden, false);
  assert.match(syncBanner.textContent, /冷卻中/, "Closed-market notice must NOT overwrite manual cooldown banner");

  // Colophon details stays closed when all sources OK
  const colDetails = ctx.document.getElementById("source-diagnostics-details");
  assert.equal(colDetails.hasAttribute("open"), false);

  // Open Quote Modal and verify interactive pointermove updates tooltip
  ctx.api.openQuoteModal("us10y");
  const qModal = ctx.document.getElementById("quote-modal");
  assert.equal(qModal.hidden, false);
  assert.equal(ctx.document.body.classList.contains("modal-open"), true);
  const svg = qModal.querySelector("svg[data-interactive-chart]");
  assert.ok(svg);
  svg.dispatchEvent({ type: "pointermove", clientX: 240 });
  const tip = qModal.querySelector(".quote-chart-tooltip");
  assert.equal(tip.hidden, false, "Hovering Quote Modal SVG must reveal crosshair tooltip");
  assert.match(tip.textContent, /\d{4}-\d{2}-\d{2} · 5\./);
  ctx.api.closeAllModals();
  assert.equal(ctx.document.body.classList.contains("modal-open"), false);

  // Zero Count Numbers Rule: no digits on non-ESG-pillar buttons/tabs
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="markets"]'));
  for (const sel of [
    "[data-tab]",
    "[data-market-scope]",
    "[data-heatmap-source]",
    "[data-archive-section]",
    "#hide-read-btn",
    "[data-export-research]",
  ]) {
    for (const btn of ctx.document.querySelectorAll(sel)) {
      // Allow market index names like "S&P" or "NASDAQ100" only? Wait: heatmap labels are "台股市值", "台股ETF", "美股市值", "美股S&P", "美股 NASDAQ" (zero digits!)
      assert.ok(!/\(\d+\)|\d+/.test(btn.textContent), `Zero-count violation on ${sel}: "${btn.textContent}"`);
    }
  }

  // Archive jump after 1 month already cached still triggers loading all months
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="archive"]'));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(ctx.api.state.archiveMonthCache.has("2026-12"), false, "Initial open loads only latest month");
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="esg"]'));
  ctx.api.state.esgPillar = "S 勞權與公正轉型";
  ctx.api.renderAll();
  const jumpBtn = ctx.document.querySelector("[data-jump-archive-esg]");
  assert.ok(jumpBtn);
  ctx.dispatchClick(jumpBtn);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ctx.api.state.archiveMonthCache.has("2026-11"), true, "Jumping from ESG empty state to archive must load older months even when 1 month was cached");
});

test("Wave 1 Extra: #front-ticker-status tracks active focus market (TW open vs US closed) & TV theme sync respects hidden container", async () => {
  // Monday 2027-01-04 02:00Z = 10:00 TPE (TW OPEN) and Sunday 21:00 EST (US CLOSED)
  const ctx = await bootFrontendApp({ fakeNow: "2027-01-04T02:00:00Z" });
  const badge = ctx.document.getElementById("front-ticker-status");
  // Default focus at 10:00 TPE is TW ("evening"), which is OPEN -> badge hidden
  assert.equal(badge.hidden, true, "TW is open at 10:00 TPE so badge should be hidden");

  // Switch focus to US ("morning"), which is CLOSED -> badge shown
  ctx.dispatchClick(ctx.document.querySelector('[data-focus-market="morning"]'));
  assert.equal(badge.hidden, false, "US is closed on Sunday night ET so badge must be visible");
  assert.match(badge.textContent, /休市中/);

  // Open markets tab -> switch to US TradingView heatmap -> toggle theme resets data-loaded="false"
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="markets"]'));
  ctx.dispatchClick(ctx.document.querySelector('[data-heatmap-source="AllUSA"]'));
  const wrap = ctx.document.querySelector("[data-tv-wrap]");
  const iframe = ctx.document.getElementById("tv-heatmap-iframe");
  assert.ok(wrap && iframe);
  wrap.setAttribute("data-loaded", "true");
  const prevSrc = iframe.getAttribute("src");
  ctx.dispatchClick(ctx.document.getElementById("theme-toggle"));
  assert.equal(wrap.getAttribute("data-loaded"), "false", "Theme switch on visible TV heatmap must reset data-loaded to false");
  assert.notEqual(iframe.getAttribute("src"), prevSrc, "TV iframe src must update to new theme");

  // Switch away to 'all' tab (hiding #all-markets-section) -> toggling theme must NOT mutate hidden iframe
  ctx.dispatchClick(ctx.document.querySelector('[data-tab="all"]'));
  wrap.setAttribute("data-loaded", "true");
  const srcWhileHidden = iframe.getAttribute("src");
  ctx.dispatchClick(ctx.document.getElementById("theme-toggle"));
  assert.equal(iframe.getAttribute("src"), srcWhileHidden, "Must guard hidden TradingView iframe from theme reloads");
});

test("Wave 2 B3: Quote Modal crosshair math & offline cache banner in #sync-banner", async () => {
  const ctx = await bootFrontendApp({ offlineCacheHeader: true });
  const banner = ctx.document.getElementById("sync-banner");
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /離線快取/);

  // Quote modal interactive crosshair point index mapping
  assert.equal(ctx.api.computeChartPointIndex(12, 460, 12, 10), 0);
  assert.equal(ctx.api.computeChartPointIndex(448, 460, 12, 10), 9);
  assert.equal(ctx.api.computeChartPointIndex(230, 460, 12, 10), 5);
  const dates = ctx.api.buildHistoryDates("2026-12-31", 5, false);
  assert.equal(dates.length, 5);
  assert.equal(dates[dates.length - 1], "2026-12-31");
});

test("Manifest, CSS WCAG AA contrast, touch targets, scroll-margin-top, and content-visibility", () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  assert.equal(manifest.orientation, undefined, "orientation lock must be removed");
  for (const icon of manifest.icons) {
    if (icon.purpose) {
      assert.notEqual(icon.purpose, "any maskable", "any and maskable purposes must be separate icon entries");
    }
  }
  assert.ok(manifest.icons.some((i) => i.purpose === "any"));
  assert.ok(manifest.icons.some((i) => i.purpose === "maskable"));

  const styles = fs.readFileSync(STYLES_CSS_PATH, "utf8");
  assert.ok(!/\.archive-sec-btn\.is-zero-count\s*\{[^}]*opacity:\s*0\.58/.test(styles), "Zero-count button must not fail AA with opacity 0.58");
  assert.match(styles, /scroll-margin-top:\s*4\.5rem/);
  assert.match(styles, /content-visibility:\s*auto/);
  assert.match(styles, /\.factcheck-drawer\[data-open="false"\][\s\S]*?visibility:\s*hidden/);
  assert.match(styles, /body\.modal-open\s*\{[^}]*overflow:\s*hidden/);
});
