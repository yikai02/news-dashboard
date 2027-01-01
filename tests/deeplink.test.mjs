import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP_JS_PATH = path.join(REPO_ROOT, "public", "app.js");
const INDEX_HTML_PATH = path.join(REPO_ROOT, "public", "index.html");
const SW_JS_PATH = path.join(REPO_ROOT, "public", "sw.js");

function createMockElement(tagName = "div", attrs = {}) {
  const attrMap = new Map(Object.entries(attrs));
  const classes = new Set();
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tagName.toUpperCase(),
    id: attrs.id || "",
    dataset: {},
    hidden: false,
    value: "",
    textContent: "",
    innerHTML: "",
    href: attrs.href || "",
    isConnected: true,
    scrollCalls: [],
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) { classes.delete(c); return false; }
          classes.add(c); return true;
        }
        if (force) classes.add(c); else classes.delete(c);
        return Boolean(force);
      },
    },
    getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
    setAttribute: (k, v) => { attrMap.set(k, String(v)); },
    removeAttribute: (k) => { attrMap.delete(k); },
    hasAttribute: (k) => attrMap.has(k),
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener: () => {},
    dispatchClick: (target = null) => {
      const fns = listeners.get("click") || [];
      for (const fn of fns) fn({ target: target || el, preventDefault() {}, stopPropagation() {} });
    },
    closest: (sel) => {
      if (sel.startsWith("[data-tab]") && attrMap.has("data-tab")) return el;
      return null;
    },
    scrollIntoView: (opts) => { el.scrollCalls.push(opts || {}); },
    focus: () => {},
    querySelector: (sel) => {
      for (const ch of children) {
        if (sel.includes("data-toggle-perspective") && ch.hasAttribute("data-toggle-perspective")) return ch;
        if (sel.includes("data-toggle-label") && ch.hasAttribute("data-toggle-label")) return ch;
        if (sel.includes("perspective-panel__body") && ch.classList.contains("perspective-panel__body")) return ch;
        const nested = ch.querySelector(sel);
        if (nested) return nested;
      }
      return null;
    },
    querySelectorAll: () => [],
    appendChild: (ch) => { children.push(ch); return ch; },
    _children: children,
  };
  return el;
}

async function bootAppWithUrl(search, { ssrMatch = true } = {}) {
  const code = fs.readFileSync(APP_JS_PATH, "utf8");
  const replacedUrls = [];
  const generatedAt = "2027-01-01T20:30:44+08:00";

  // Build mock story card with perspective panel
  const storyCard = createMockElement("article", {
    "data-story-id": "s9064ef97",
    "data-story-url": "https://news.cnyes.com/news/id/6711248",
    "data-section": "business_tech",
  });
  const toggleBtn = createMockElement("button", {
    "data-toggle-perspective": "s9064ef97",
    "aria-expanded": "false",
  });
  const toggleLabel = createMockElement("span", { "data-toggle-label": "" });
  toggleLabel.textContent = "展開";
  toggleBtn.appendChild(toggleLabel);
  const perspBody = createMockElement("div", { "data-open": "false" });
  perspBody.classList.add("perspective-panel__body");
  storyCard.appendChild(toggleBtn);
  storyCard.appendChild(perspBody);

  const tabBtn = createMockElement("button", { "data-tab": "markets" });
  const docListeners = new Map();

  const mockDocument = {
    readyState: "complete",
    visibilityState: "visible",
    documentElement: createMockElement("html"),
    body: Object.assign(createMockElement("body"), {
      dataset: { generatedAt: ssrMatch ? generatedAt : "2026-12-01T00:00:00+08:00" },
    }),
    getElementById: () => null,
    querySelector: (sel) => {
      if (sel.includes('data-story-id="s9064ef97"')) return storyCard;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel.includes("data-story-id")) return [storyCard];
      return [];
    },
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    createElement: (tag) => createMockElement(tag),
  };

  const fullUrl = `https://yikai02.github.io/news-dashboard/${search}`;
  const locationObj = {
    href: fullUrl,
    search,
    protocol: "https:",
    origin: "https://yikai02.github.io",
    pathname: "/news-dashboard/",
  };

  const payload = {
    schemaVersion: 1,
    siteName: "Kyle's News",
    generatedAt,
    updatedAt: "2027-01-01 20:30",
    date: "2027-01-01",
    weekday: "星期五",
    edition: { key: "live", label: "即時更新", name: "即時版", defaultMarket: "morning" },
    leadIds: ["s9064ef97"],
    stories: [
      {
        id: "s9064ef97",
        section: "business_tech",
        title: "義大利探針卡廠Technoprobe參與景美科技私募 取得10%持股",
        source: "鉅亨網 Anue",
        score: 95,
        url: "https://news.cnyes.com/news/id/6711248",
        publishedAt: "2027-01-01T18:00:00+08:00",
        summary: "摘要內容",
        core_facts: [],
        media_perspectives: [],
      },
    ],
    macro_indicators: [],
    edition_markets: { morning: { items: [] }, evening: { items: [] } },
    sourcesStatus: [],
  };

  const timers = [];
  const sandbox = {
    console,
    URL,
    URLSearchParams,
    AbortController,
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
    navigator: {},
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    history: {
      replaceState: (_s, _t, nextUrl) => {
        replacedUrls.push(String(nextUrl));
        const u = new URL(String(nextUrl), "https://yikai02.github.io/news-dashboard/");
        locationObj.href = u.toString();
        locationObj.search = u.search;
      },
    },
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    fetch: async (url) => {
      if (String(url).includes("daily_news.json")) {
        return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
      }
      return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    },
    setTimeout: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ id, fn, ms });
      return id;
    },
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => fn(),
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {};

  vm.runInNewContext(code, sandbox, { filename: "public/app.js" });
  // Wait for async fetch microtasks to flush
  await new Promise((r) => setTimeout(r, 30));

  return { storyCard, toggleBtn, toggleLabel, perspBody, tabBtn, docListeners, replacedUrls, timers };
}

test("?story=<valid-id> scrolls to story, highlights it, and expands perspective panel (SSR path)", async () => {
  const ctx = await bootAppWithUrl("?story=s9064ef97", { ssrMatch: true });
  assert.equal(ctx.storyCard.scrollCalls.length, 1);
  assert.equal(ctx.storyCard.classList.contains("story-kbd-focus"), true);
  assert.equal(ctx.perspBody.getAttribute("data-open"), "true");
  assert.equal(ctx.toggleBtn.getAttribute("aria-expanded"), "true");
  assert.equal(ctx.toggleLabel.textContent, "收合");
});

test("?story=<valid-id> also works on dynamic render path when SSR does not match", async () => {
  const ctx = await bootAppWithUrl("?story=s9064ef97", { ssrMatch: false });
  assert.equal(ctx.storyCard.scrollCalls.length, 1);
  assert.equal(ctx.storyCard.classList.contains("story-kbd-focus"), true);
});

test("?story=<rotated-old-id> fails silently without throwing or scrolling", async () => {
  const ctx = await bootAppWithUrl("?story=nonexistent_old_id", { ssrMatch: true });
  assert.equal(ctx.storyCard.scrollCalls.length, 0);
  assert.equal(ctx.storyCard.classList.contains("story-kbd-focus"), false);
});

test("switching tabs clears ?story= from URL via syncUrlState", async () => {
  const ctx = await bootAppWithUrl("?story=s9064ef97", { ssrMatch: true });
  const clickHandlers = ctx.docListeners.get("click") || [];
  for (const fn of clickHandlers) {
    fn({ target: ctx.tabBtn, preventDefault() {}, stopPropagation() {} });
  }
  assert.ok(ctx.replacedUrls.length > 0);
  const lastUrl = ctx.replacedUrls[ctx.replacedUrls.length - 1];
  assert.ok(!lastUrl.includes("story="), `Expected story param cleared, got: ${lastUrl}`);
});

test("public/index.html app.js?v= hash matches public/app.js sha256[:8] and sw.js cache bumped", () => {
  const appBytes = fs.readFileSync(APP_JS_PATH);
  const expectedHash = crypto.createHash("sha256").update(appBytes).digest("hex").slice(0, 8);
  const indexHtml = fs.readFileSync(INDEX_HTML_PATH, "utf8");
  assert.match(indexHtml, new RegExp(`app\\.js\\?v=${expectedHash}\\b`));
  const swJs = fs.readFileSync(SW_JS_PATH, "utf8");
  assert.match(swJs, /kyles-news-shell-v6/);
});
