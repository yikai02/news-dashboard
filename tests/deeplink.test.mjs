import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP_JS_PATH = path.join(REPO_ROOT, "public", "app.js");
const INDEX_HTML_PATH = path.join(REPO_ROOT, "public", "index.html");
const SW_JS_PATH = path.join(REPO_ROOT, "public", "sw.js");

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
      const top = stack[stack.length - 1];
      top._text += decodeEntities(m[5]);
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
  if (commaParts.length > 1) {
    return commaParts.some((part) => matchesSimpleSelector(el, part));
  }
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

  // Tag
  const tagM = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
  if (tagM) {
    if (el.tagName !== tagM[0].toUpperCase()) return false;
    rest = rest.slice(tagM[0].length);
  }
  // ID
  const idRe = /#([a-zA-Z0-9_-]+)/g;
  let im;
  while ((im = idRe.exec(rest))) {
    if (el.id !== im[1]) return false;
  }
  rest = rest.replace(idRe, "");
  // Attributes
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
  // Classes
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
    querySelector: (sel) => {
      return el.querySelectorAll(sel)[0] || null;
    },
    scrollIntoView: (opts) => {
      el.scrollCalls.push(opts || {});
    },
    focus: () => {
      el.focusCalls += 1;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 140 }),
  };

  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function buildStoryPayload(generatedAt) {
  return {
    schemaVersion: 1,
    siteName: "Kyle's News",
    generatedAt,
    updatedAt: "2027-01-02 14:00",
    date: "2027-01-02",
    weekday: "星期六",
    edition: { key: "live", label: "即時更新", name: "即時版", defaultMarket: "evening" },
    leadIds: ["slead001", "slead002"],
    dailyBriefing: {
      points: ["焦點主軸：頭條一", "永續焦點：ESG 報導", "市場脈動"],
      targets: [
        { type: "story", id: "slead001" },
        { type: "story", id: "sesg0004" },
        { type: "tab", tab: "markets" },
      ],
    },
    stories: [
      {
        id: "slead001",
        section: "business_tech",
        title: "頭條一：太空資料中心獲批",
        source: "Yahoo 奇摩財經",
        score: 95,
        mediaCount: 3,
        url: "https://example.com/lead1",
        publishedAt: "2027-01-02T03:09:04+08:00",
        summary: "摘要一",
        core_facts: [{ text: "8.8萬顆衛星", metric: "8.8萬顆", confirmed_by: ["鉅亨網"] }],
        media_perspectives: [
          { media: "鉅亨網", angle: "算力", headline: "A", url: "https://example.com/a", focus: "F" },
          { media: "經濟日報", angle: "產業", headline: "B", url: "https://example.com/b", focus: "G" },
        ],
        sources: [{ media: "Yahoo 奇摩財經", headline: "頭條一", url: "https://example.com/lead1" }],
      },
      {
        id: "slead002",
        section: "business_tech",
        title: "頭條二：探針卡入股景美科技",
        source: "TechNews 科技新報",
        score: 92,
        mediaCount: 2,
        url: "https://example.com/lead2",
        publishedAt: "2027-01-02T10:56:03+08:00",
        summary: "摘要二",
        core_facts: [],
        media_perspectives: [],
        sources: [{ media: "TechNews 科技新報", headline: "頭條二", url: "https://example.com/lead2" }],
      },
      {
        id: "snonlead3",
        section: "business_tech",
        title: "非頭條三：半導體設備訂單成長",
        source: "經濟日報",
        score: 84,
        mediaCount: 1,
        url: "https://example.com/nonlead3",
        publishedAt: "2027-01-02T08:00:00+08:00",
        summary: "摘要三",
        core_facts: [{ text: "訂單成長 20%", metric: "20%", confirmed_by: ["經濟日報"] }],
        media_perspectives: [],
        sources: [{ media: "經濟日報", headline: "非頭條三", url: "https://example.com/nonlead3" }],
      },
      {
        id: "sesg0004",
        section: "esg",
        title: "永續焦點四：碳費與淨零金融",
        source: "ESG News",
        score: 80,
        mediaCount: 1,
        esgDimensions: ["G 永續揭露與金融"],
        url: "https://example.com/esg4",
        publishedAt: "2027-01-02T07:00:00+08:00",
        summary: "摘要四",
        core_facts: [],
        media_perspectives: [],
        sources: [{ media: "ESG News", headline: "永續焦點四", url: "https://example.com/esg4" }],
      },
    ],
    macro_indicators: [],
    edition_markets: { morning: { items: [] }, evening: { items: [] } },
    sourcesStatus: [],
  };
}

function buildSkeletonDom({ ssrGeneratedAt, includeSsrCards = true }) {
  const root = createElement("html");
  const body = createElement("body", { "data-generated-at": ssrGeneratedAt });
  root.appendChild(body);

  const ssrLeadHtml = includeSsrCards
    ? `<article class="lead-story" data-story-id="slead001" data-story-url="https://example.com/lead1" data-section="business_tech">
        <div class="lead-story__primary">
          <h3 class="lead-story__headline"><a href="https://example.com/lead1" data-story-link="slead001">頭條一</a></h3>
          <div class="story-meta">
            <span class="story-meta__item story-meta__score" role="button" data-toggle-story="slead001" aria-expanded="false" aria-controls="drawer-lead-slead001" tabindex="0">重要性 95</span>
            <button type="button" class="bookmark-btn" data-bookmark-story="slead001" aria-pressed="false">☆</button>
          </div>
          <div class="factcheck-disclosure">
            <button type="button" class="factcheck-toggle" data-toggle-story="slead001" aria-expanded="false" aria-controls="drawer-lead-slead001"><span>查核</span><span data-toggle-label>展開</span></button>
            <div id="drawer-lead-slead001" class="factcheck-drawer" data-open="false" aria-hidden="true" inert></div>
          </div>
        </div>
        <aside class="perspective-panel">
          <button type="button" class="perspective-mobile-toggle" data-toggle-perspective="slead001" aria-expanded="false" aria-controls="persp-lead-slead001"><span>對照</span><span data-toggle-label>展開</span></button>
          <div id="persp-lead-slead001" class="perspective-panel__body" data-open="false"></div>
        </aside>
      </article>`
    : "";

  const ssrNonLeadHtml = includeSsrCards
    ? `<article class="story-card" data-story-id="snonlead3" data-story-url="https://example.com/nonlead3" data-section="business_tech">
        <h3 class="story-card__headline"><a href="https://example.com/nonlead3" data-story-link="snonlead3">非頭條三</a></h3>
        <div class="story-meta">
          <span class="story-meta__item story-meta__score" role="button" data-toggle-story="snonlead3" aria-expanded="false" aria-controls="drawer-front-snonlead3" tabindex="0">重要性 84</span>
          <button type="button" class="bookmark-btn" data-bookmark-story="snonlead3" aria-pressed="false">☆</button>
        </div>
        <div class="factcheck-disclosure">
          <button type="button" class="factcheck-toggle" data-toggle-story="snonlead3" aria-expanded="false" aria-controls="drawer-front-snonlead3"><span>查核</span><span data-toggle-label>展開</span></button>
          <div id="drawer-front-snonlead3" class="factcheck-drawer" data-open="false" aria-hidden="true" inert></div>
        </div>
      </article>`
    : "";

  body.innerHTML = `
    <header class="masthead">
      <div class="utility-actions">
        <button type="button" id="hide-read-btn" class="utility-btn" data-toggle-hide-read aria-pressed="false">隱藏已讀</button>
        <button type="button" id="saved-filter-btn" class="utility-btn" data-toggle-saved-view aria-pressed="false">☆ 收藏</button>
      </div>
      <input id="news-search" type="search" />
    </header>
    <nav class="primary-tabs">
      <button type="button" class="filter-btn" data-tab="all" aria-pressed="true">全部總覽</button>
      <button type="button" class="filter-btn" data-tab="markets" aria-pressed="false">市場數據</button>
      <button type="button" class="filter-btn" data-tab="esg" aria-pressed="false">ESG 與環境</button>
      <button type="button" class="filter-btn" data-tab="archive" aria-pressed="false">歷史歸檔</button>
    </nav>
    <main id="main-content">
      <div id="sync-banner" class="sync-banner" hidden aria-hidden="true"></div>
      <section id="front-ticker-section"><div id="front-ticker-rail"></div></section>
      <section id="exec-briefing-section"><ol id="exec-briefing-list"></ol></section>
      <section id="search-market-matches" hidden aria-hidden="true"></section>
      <section id="saved-banner" hidden aria-hidden="true"></section>
      <section id="all-markets-section" hidden aria-hidden="true"></section>
      <section id="error-state" hidden aria-hidden="true"><p data-error-msg></p></section>
      <section id="empty-state" hidden aria-hidden="true"><h3></h3><p></p><button type="button" data-reset-filters>重設</button></section>
      <section id="lead-section"><h2 id="lead-heading">今日焦點頭條</h2><div id="lead-stories-container">${ssrLeadHtml}</div></section>
      <section id="biz-section"><div id="biz-stories-container">${ssrNonLeadHtml}</div></section>
      <section id="esg-section"><div id="esg-stories-container"></div></section>
      <section id="deep-section"><div id="deep-stories-container"></div></section>
      <section id="pure-grid-section" hidden aria-hidden="true"><h2 id="pure-grid-heading"></h2><p id="pure-grid-desc"></p><div id="esg-research-toolbar" hidden aria-hidden="true"></div><div id="pure-grid-container"></div></section>
      <section id="archive-section" hidden aria-hidden="true">
        <select id="archive-month-filter"><option value="all">全部月份</option></select>
        <p id="archive-stats"></p>
        <button type="button" id="archive-expand-btn" data-archive-expand-all>展開全部日期</button>
        <div id="archive-esg-toolbar" hidden aria-hidden="true"></div>
        <div id="archive-container"></div>
      </section>
    </main>
    <div id="toast-region" class="toast-region" role="status" aria-live="polite" hidden aria-hidden="true"></div>
  `;
  return { root, body };
}

async function bootApp(search, { ssrMatch = true, delayFetchMs = 0, includeSsrCards = true, archiveDays = null } = {}) {
  const code = fs.readFileSync(APP_JS_PATH, "utf8");
  const generatedAt = "2027-01-02T14:00:55+08:00";
  const { root, body } = buildSkeletonDom({
    ssrGeneratedAt: ssrMatch ? generatedAt : "2026-12-01T00:00:00+08:00",
    includeSsrCards,
  });

  const docListeners = new Map();
  const replacedUrls = [];
  const scrollTopCalls = [];
  const payload = buildStoryPayload(generatedAt);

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
    createElement: (tag) => createElement(tag),
  };

  const fullUrl = `https://yikai02.github.io/news-dashboard/${search}`;
  const locationObj = {
    href: fullUrl,
    search,
    protocol: "https:",
    origin: "https://yikai02.github.io",
    pathname: "/news-dashboard/",
  };

  let resolveDelayedFetch = null;
  const timers = [];

  const sandbox = {
    __KYLES_ENABLE_TEST_API__: true,
    console,
    URL,
    URLSearchParams,
    AbortController,
    DOMException,
    Date,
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
    navigator: { onLine: true },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    history: {
      replaceState: (_s, _t, nextUrl) => {
        replacedUrls.push(String(nextUrl));
        const u = new URL(String(nextUrl), "https://yikai02.github.io/news-dashboard/");
        locationObj.href = u.toString();
        locationObj.search = u.search;
      },
    },
    scrollTo: (opts) => scrollTopCalls.push(opts),
    matchMedia: () => ({ matches: true, addEventListener: () => {} }),
    fetch: async (url) => {
      const u = String(url);
      if (u.includes("daily_news.json")) {
        if (delayFetchMs > 0) {
          await new Promise((r) => {
            resolveDelayedFetch = r;
          });
        }
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          json: async () => payload,
          text: async () => JSON.stringify(payload),
        };
      }
      if (u.includes("archive/index.json") && archiveDays) {
        const idx = {
          schemaVersion: 1,
          updatedAt: "2027-01-02 14:00",
          totalDays: archiveDays.length,
          totalItems: archiveDays.reduce((a, d) => a + d.items.length, 0),
          months: [{ month: "2027-01", file: "2027-01.json", days: archiveDays.length, items: archiveDays[0].items.length }],
        };
        return { ok: true, status: 200, headers: new Map(), json: async () => idx };
      }
      if (u.includes("archive/2027-01.json") && archiveDays) {
        return { ok: true, status: 200, headers: new Map(), json: async () => ({ days: archiveDays }) };
      }
      return { ok: false, status: 404, headers: new Map(), json: async () => ({}), text: async () => "" };
    },
    setTimeout: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => fn(),
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {};

  vm.runInNewContext(code, sandbox, { filename: "public/app.js" });
  if (delayFetchMs === 0) {
    await new Promise((r) => setTimeout(r, 30));
  }

  return {
    document: mockDocument,
    docListeners,
    replacedUrls,
    timers,
    api: sandbox.__KYLES_TEST_API__,
    releaseFetch: async () => {
      if (resolveDelayedFetch) resolveDelayedFetch();
      await new Promise((r) => setTimeout(r, 30));
    },
    click: (el) => {
      const handlers = docListeners.get("click") || [];
      for (const fn of handlers) {
        fn({ target: el, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, preventDefault() {}, stopPropagation() {} });
      }
    },
  };
}

test("?story=<lead-id> focuses existing SSR card IMMEDIATELY without waiting for daily_news.json fetch and uses block:start", async () => {
  const ctx = await bootApp("?story=slead001", { ssrMatch: true, delayFetchMs: 5000, includeSsrCards: true });
  const card = ctx.document.querySelector('article[data-story-id="slead001"]');
  assert.ok(card, "SSR lead card should exist");
  assert.equal(card.scrollCalls.length, 1, "Should scroll immediately on SSR DOM before JSON fetch completes");
  assert.equal(card.scrollCalls[0].block, "start", "Must scroll with block:'start' so tall mobile headlines are not clipped");
  assert.equal(card.classList.contains("story-kbd-focus"), true);
  const perspBody = card.querySelector(".perspective-panel__body");
  assert.equal(perspBody.getAttribute("data-open"), "true");
  assert.equal(perspBody.hasAttribute("inert"), false);
  await ctx.releaseFetch();
});

test("?story=<non-lead-id> dynamically renders and auto-expands .factcheck-drawer with inert removed (no false-positive pre-built mock)", async () => {
  // Start with ZERO SSR cards and ssrMatch:false so renderAll() MUST build DOM dynamically
  const ctx = await bootApp("?story=snonlead3", { ssrMatch: false, includeSsrCards: false });
  const card = ctx.document.querySelector('article[data-story-id="snonlead3"]');
  assert.ok(card, "Dynamic renderAll() must create non-lead story card #3");
  assert.equal(card.scrollCalls.length, 1);
  assert.equal(card.scrollCalls[0].block, "start");
  assert.equal(card.classList.contains("story-kbd-focus"), true);
  const drawer = card.querySelector(".factcheck-drawer");
  const fcToggle = card.querySelector("button.factcheck-toggle");
  const scoreBtn = card.querySelector(".story-meta__score");
  assert.ok(drawer, "Non-lead card must have factcheck-drawer");
  assert.equal(drawer.getAttribute("data-open"), "true", "Non-lead deep link must auto-expand .factcheck-drawer");
  assert.equal(drawer.getAttribute("aria-hidden"), "false");
  assert.equal(drawer.hasAttribute("inert"), false);
  assert.equal(fcToggle.getAttribute("aria-expanded"), "true");
  assert.equal(scoreBtn.getAttribute("aria-expanded"), "true");
});

test("?story=<rotated-old-id> shows friendly Toast with 1-tap Archive jump button instead of silent failure", async () => {
  const ctx = await bootApp("?story=s_expired_999", { ssrMatch: true, includeSsrCards: true });
  const toast = ctx.document.getElementById("toast-region");
  assert.ok(toast, "#toast-region should exist");
  assert.equal(toast.hidden, false, "Toast must be shown for expired/rotated ?story=");
  assert.equal(toast.getAttribute("aria-hidden"), "false");
  assert.match(toast.textContent, /歸檔|輪替/);
  const jumpBtn = toast.querySelector("[data-toast-action]");
  assert.ok(jumpBtn, "Toast must provide a 1-tap button to jump to Archive");
  assert.match(jumpBtn.textContent, /歷史歸檔/);
  ctx.click(jumpBtn);
  assert.equal(ctx.api.state.tab, "archive", "Clicking toast action must switch to archive tab");
});

test("switching tabs clears ?story= from URL via syncUrlState", async () => {
  const ctx = await bootApp("?story=slead001", { ssrMatch: true });
  const marketsTab = ctx.document.querySelector('[data-tab="markets"]');
  ctx.click(marketsTab);
  assert.ok(ctx.replacedUrls.length > 0);
  const lastUrl = ctx.replacedUrls[ctx.replacedUrls.length - 1];
  assert.ok(!lastUrl.includes("story="), `Expected story param cleared, got: ${lastUrl}`);
});

test("sw.js cache is bumped to v7 and index.html references versioned app.js", () => {
  const swJs = fs.readFileSync(SW_JS_PATH, "utf8");
  assert.match(swJs, /kyles-news-shell-v7/);
  const indexHtml = fs.readFileSync(INDEX_HTML_PATH, "utf8");
  assert.match(indexHtml, /app\.js\?v=[0-9a-f]{8}\b/);
});
