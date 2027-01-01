import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function loadWidgetModule() {
  return require("../public/widget/kyles-news-widget.js");
}

function createMockRuntime() {
  class MockColor {
    constructor(hex, alpha = 1) {
      this.hex = hex;
      this.alpha = alpha;
    }
    static dynamic(light, dark) {
      return { kind: "dynamic", light, dark };
    }
  }

  class MockFont {
    constructor(kind, size) {
      this.kind = kind;
      this.size = size;
    }
    static boldSystemFont(size) { return new MockFont("bold", size); }
    static semiboldSystemFont(size) { return new MockFont("semibold", size); }
    static mediumSystemFont(size) { return new MockFont("medium", size); }
    static systemFont(size) { return new MockFont("regular", size); }
    static boldMonospacedSystemFont(size) { return new MockFont("boldMono", size); }
    static regularMonospacedSystemFont(size) { return new MockFont("mono", size); }
  }

  class MockSize {
    constructor(width, height) {
      this.width = width;
      this.height = height;
    }
  }

  class MockText {
    constructor(text) {
      this.kind = "text";
      this.text = String(text);
      this.font = null;
      this.textColor = null;
      this.lineLimit = null;
      this.minimumScaleFactor = null;
      this.url = null;
    }
  }

  class MockStack {
    constructor() {
      this.kind = "stack";
      this.children = [];
      this.layout = "horizontal";
      this.spacing = 0;
      this.padding = null;
      this.size = null;
      this.backgroundColor = null;
      this.cornerRadius = 0;
      this.url = null;
    }
    layoutHorizontally() { this.layout = "horizontal"; }
    layoutVertically() { this.layout = "vertical"; }
    centerAlignContent() { this.align = "center"; }
    topAlignContent() { this.align = "top"; }
    setPadding(t, l, b, r) { this.padding = [t, l, b, r]; }
    addSpacer(len = null) {
      const sp = { kind: "spacer", length: len };
      this.children.push(sp);
      return sp;
    }
    addText(text) {
      const t = new MockText(text);
      this.children.push(t);
      return t;
    }
    addStack() {
      const s = new MockStack();
      this.children.push(s);
      return s;
    }
  }

  class MockListWidget extends MockStack {
    constructor() {
      super();
      this.kind = "widget";
      this.refreshAfterDate = null;
    }
  }

  return {
    ListWidget: MockListWidget,
    Color: MockColor,
    Font: MockFont,
    Size: MockSize,
  };
}

function collectNodes(node, out = { texts: [], stacks: [] }) {
  if (!node || typeof node !== "object") return out;
  if (node.kind === "text") out.texts.push(node);
  if (node.kind === "stack" || node.kind === "widget") {
    out.stacks.push(node);
    for (const ch of node.children || []) collectNodes(ch, out);
  }
  return out;
}

const SAMPLE_PAYLOAD = {
  siteName: "Kyle's News",
  updatedAt: "2027-01-01 20:30",
  generatedAt: "2027-01-01T20:30:44+08:00",
  leadIds: ["lead-2", "lead-1"],
  stories: [
    {
      id: "other-1",
      title: "第三則高分新聞標題測試內容",
      source: "Yahoo 奇摩財經",
      score: 88,
      url: "https://example.com/other-1",
    },
    {
      id: "lead-1",
      title: "川普加徵加拿大汽車關稅至35%！低於揚言的50% 豐田本田曝險最大",
      source: "鉅亨網 Anue",
      score: 95,
      url: "https://example.com/lead-1",
    },
    {
      id: "lead-2",
      title: "義大利探針卡廠Technoprobe參與景美科技私募取得10%持股並深化先進封裝合作夥伴關係超長標題測試",
      source: "鉅亨網 Anue",
      score: 96,
      url: "https://example.com/lead-2",
    },
    {
      id: "other-2",
      title: "第四則高分新聞標題測試內容",
      source: "科技新報",
      score: 84,
      url: "https://example.com/other-2",
    },
    {
      id: "other-3",
      title: "第五則高分新聞不應出現在大型四則限制內",
      source: "經濟日報",
      score: 81,
      url: "https://example.com/other-3",
    },
  ],
};

test("selectFocusStories prioritizes leadIds order, deduplicates, and URL-encodes deep links", () => {
  const { selectFocusStories, buildDeepLink } = loadWidgetModule();
  const items = selectFocusStories(SAMPLE_PAYLOAD, 4);
  assert.equal(items.length, 4);
  assert.deepEqual(
    items.map((s) => s.id),
    ["lead-2", "lead-1", "other-1", "other-2"]
  );
  assert.equal(
    items[0].deepLink,
    "https://yikai02.github.io/news-dashboard/?story=lead-2"
  );
  assert.equal(
    buildDeepLink("id with/special&chars"),
    "https://yikai02.github.io/news-dashboard/?story=id%20with%2Fspecial%26chars"
  );
});

test("selectFocusStories safely filters malformed and empty payloads without undefined/null text", () => {
  const { selectFocusStories } = loadWidgetModule();
  assert.deepEqual(selectFocusStories(null, 2), []);
  assert.deepEqual(selectFocusStories({ stories: [] }, 2), []);
  const messy = {
    leadIds: ["missing-id", null],
    stories: [
      { id: "bad-1", title: "   " },
      null,
      { id: "ok-1", title: "  有效標題  ", source: null, score: undefined },
    ],
  };
  const items = selectFocusStories(messy, 2);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "有效標題");
  assert.equal(items[0].source, "");
  assert.equal(items[0].score, null);
});

test("createWidget renders small, medium, large, and lockscreen with strict line limits and dynamic colors", () => {
  const { createWidget } = loadWidgetModule();

  // Medium (4x2): 2 stories, lineLimit=2, per-row deepLink, header homepage link, refresh ~15 min
  const rtMed = createMockRuntime();
  const before = Date.now();
  const wMed = createWidget({ payload: SAMPLE_PAYLOAD, fromCache: false, error: null }, "medium", rtMed);
  const medNodes = collectNodes(wMed);
  const medStoryRows = medNodes.stacks.filter((s) => s.url && s.url.includes("?story="));
  assert.equal(medStoryRows.length, 2);
  assert.equal(medStoryRows[0].url, "https://yikai02.github.io/news-dashboard/?story=lead-2");
  assert.equal(medStoryRows[1].url, "https://yikai02.github.io/news-dashboard/?story=lead-1");
  const medTitleNodes = medNodes.texts.filter((t) => t.text.includes("Technoprobe") || t.text.includes("加拿大汽車關稅"));
  assert.equal(medTitleNodes.length, 2);
  for (const tn of medTitleNodes) {
    assert.equal(tn.lineLimit, 2);
    assert.ok(tn.font.size >= 14.5, `Expected enlarged medium title font >= 14.5, got ${tn.font.size}`);
    assert.ok(tn.minimumScaleFactor > 0 && tn.minimumScaleFactor <= 0.95);
  }
  assert.equal(wMed.backgroundColor.kind, "dynamic");
  assert.ok(wMed.refreshAfterDate instanceof Date);
  const deltaMin = (wMed.refreshAfterDate.getTime() - before) / 60000;
  assert.ok(deltaMin >= 14 && deltaMin <= 16);

  // Small (2x2): 1 story, lineLimit=3, widget-level url set
  const rtSm = createMockRuntime();
  const wSm = createWidget({ payload: SAMPLE_PAYLOAD, fromCache: false, error: null }, "small", rtSm);
  const smNodes = collectNodes(wSm);
  const smTitle = smNodes.texts.find((t) => t.text.includes("Technoprobe"));
  assert.ok(smTitle);
  assert.equal(smTitle.lineLimit, 3);
  assert.equal(wSm.url, "https://yikai02.github.io/news-dashboard/?story=lead-2");

  // Large (4x4): 4 stories, lineLimit=2
  const rtLg = createMockRuntime();
  const wLg = createWidget({ payload: SAMPLE_PAYLOAD, fromCache: false, error: null }, "large", rtLg);
  const lgNodes = collectNodes(wLg);
  const lgStoryRows = lgNodes.stacks.filter((s) => s.url && s.url.includes("?story="));
  assert.equal(lgStoryRows.length, 4);

  // Lock screen (accessoryRectangular): 1 story, lineLimit=2
  const rtLock = createMockRuntime();
  const wLock = createWidget({ payload: SAMPLE_PAYLOAD, fromCache: false, error: null }, "accessoryRectangular", rtLock);
  const lockNodes = collectNodes(wLock);
  const lockTitle = lockNodes.texts.find((t) => t.text.includes("Technoprobe"));
  assert.ok(lockTitle);
  assert.equal(lockTitle.lineLimit, 2);
});

test("loadNewsPayload falls back to local cache when network fails and marks header with 快取", async () => {
  const { loadNewsPayload, formatUpdatedLabel, createWidget } = loadWidgetModule();
  const files = new Map([["/cache/kyles-news-widget-cache.json", JSON.stringify(SAMPLE_PAYLOAD)]]);
  const mockFm = {
    cacheDirectory: () => "/cache",
    joinPath: (a, b) => `${a}/${b}`,
    fileExists: (p) => files.has(p),
    readString: (p) => files.get(p),
    writeString: (p, v) => files.set(p, v),
  };
  const result = await loadNewsPayload({
    fetchJson: async () => { throw new Error("network timeout"); },
    fileManager: mockFm,
  });
  assert.equal(result.fromCache, true);
  assert.ok(result.payload);
  assert.match(formatUpdatedLabel(result.payload, true), /快取.*20:30/);

  const w = createWidget(result, "medium", createMockRuntime());
  const nodes = collectNodes(w);
  assert.ok(nodes.texts.some((t) => t.text.includes("快取")));
  assert.ok(nodes.texts.some((t) => t.text.includes("Technoprobe")));
});

test("cold-start offline without cache degrades cleanly without throwing", async () => {
  const { loadNewsPayload, createWidget } = loadWidgetModule();
  const mockFm = {
    cacheDirectory: () => "/cache",
    joinPath: (a, b) => `${a}/${b}`,
    fileExists: () => false,
    readString: () => "",
    writeString: () => {},
  };
  const result = await loadNewsPayload({
    fetchJson: async () => { throw new Error("offline"); },
    fileManager: mockFm,
  });
  assert.equal(result.payload, null);
  assert.ok(result.error);

  const w = createWidget(result, "medium", createMockRuntime());
  const nodes = collectNodes(w);
  assert.equal(w.url, "https://yikai02.github.io/news-dashboard/");
  assert.ok(nodes.texts.some((t) => t.text.includes("暫無法連線")));
  assert.ok(!nodes.texts.some((t) => /undefined|null/.test(t.text)));
});
