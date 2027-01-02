import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WIDGET_PATH = path.resolve(__dirname, "../public/widget/kyles-news-widget.js");

function loadWidgetModule() {
  delete require.cache[require.resolve(WIDGET_PATH)];
  return require(WIDGET_PATH);
}

function createMockRuntime(extra = {}) {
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
      this.centerAlign = false;
    }
    centerAlignText() { this.centerAlign = true; }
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
    bottomAlignContent() { this.align = "bottom"; }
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
      this.layout = "vertical";
      this.refreshAfterDate = null;
    }
  }

  return {
    ListWidget: MockListWidget,
    Color: MockColor,
    Font: MockFont,
    Size: MockSize,
    ...extra,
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

// Conservative PingFang TC worst-case height estimator (1.35x CJK line height)
function estimateNodeHeight(node) {
  if (!node) return 0;
  if (node.kind === "spacer") return typeof node.length === "number" ? node.length : 0;
  if (node.kind === "text") {
    const size = node.font?.size || 12;
    const lines = node.lineLimit || 1;
    return size * 1.35 * lines;
  }
  if (node.kind === "stack" || node.kind === "widget") {
    if (node.size && typeof node.size.height === "number" && node.size.height > 0) {
      return node.size.height;
    }
    const padV = Array.isArray(node.padding) ? (node.padding[0] || 0) + (node.padding[2] || 0) : 0;
    const childHeights = (node.children || []).map(estimateNodeHeight);
    if (node.layout === "horizontal") {
      return padV + (childHeights.length ? Math.max(...childHeights) : 0);
    }
    const nonSpacer = (node.children || []).filter((c) => !(c.kind === "spacer" && c.length === null));
    const gaps = Math.max(0, nonSpacer.length - 1) * (node.spacing || 0);
    return padV + childHeights.reduce((a, b) => a + b, 0) + gaps;
  }
  return 0;
}

const SAMPLE_PAYLOAD = {
  siteName: "Kyle's News",
  updatedAt: "2027-01-01 20:30",
  generatedAt: "2027-01-01T20:30:44+08:00",
  leadIds: ["lead-2", "lead-1"],
  stories: [
    {
      id: "other-1",
      section: "esg",
      title: "歐盟 CBAM 碳邊境調整機制正式擴張至下游機械零組件",
      source: "ESG News",
      score: 88,
      url: "https://example.com/other-1",
    },
    {
      id: "lead-1",
      section: "business_tech",
      title: "川普加徵加拿大汽車關稅至35%！低於揚言的50% 豐田本田曝險最大",
      source: "鉅亨網 Anue",
      score: 95,
      url: "https://example.com/lead-1",
    },
    {
      id: "lead-2",
      section: "business_tech",
      title: "義大利探針卡廠Technoprobe參與景美科技私募取得10%持股並深化先進封裝合作夥伴關係超長標題測試",
      source: "鉅亨網 Anue",
      score: 96,
      url: "https://example.com/lead-2",
    },
    {
      id: "other-2",
      section: "deep",
      title: "台灣電網韌性與離岸風電併網延宕的結構性制度瓶頸深度解析",
      source: "報導者",
      score: 84,
      url: "https://example.com/other-2",
    },
    {
      id: "other-3",
      section: "esg",
      title: "金管會發布永續金融評鑑新規 擴大上市櫃轉型計畫揭露範圍",
      source: "今周刊 ESG",
      score: 81,
      url: "https://example.com/other-3",
    },
    {
      id: "other-4",
      section: "deep",
      title: "全球半導體地緣供應鏈重組與高階封裝產能外移觀察",
      source: "公視新聞網",
      score: 79,
      url: "https://example.com/other-4",
    },
    {
      id: "other-5",
      section: "business_tech",
      title: "台積電熊本二廠量產時程更新與先進製程資本支出展望",
      source: "經濟日報",
      score: 77,
      url: "https://example.com/other-5",
    },
  ],
};

test("selectFocusStories prioritizes leadIds order, deduplicates, supports section filter, and URL-encodes deep links", () => {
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

  // Section filtering via options
  const esgOnly = selectFocusStories(SAMPLE_PAYLOAD, 4, { section: "esg" });
  assert.deepEqual(esgOnly.map((s) => s.id), ["other-1", "other-3"]);
  const deepOnly = selectFocusStories(SAMPLE_PAYLOAD, 4, { section: "deep" });
  assert.deepEqual(deepOnly.map((s) => s.id), ["other-2", "other-4"]);
});

test("selectFocusStories safely filters malformed/empty payloads and guards score > 0", () => {
  const { selectFocusStories, formatMetaLine } = loadWidgetModule();
  assert.deepEqual(selectFocusStories(null, 2), []);
  assert.deepEqual(selectFocusStories({ stories: [] }, 2), []);
  const messy = {
    leadIds: ["missing-id", null],
    stories: [
      { id: "bad-1", title: "   " },
      null,
      { id: "ok-1", title: "  有效標題  ", source: null, score: 0, section: "esg" },
      { id: "ok-2", title: "負分防呆", source: "測試媒體", score: -5, section: "deep" },
    ],
  };
  const items = selectFocusStories(messy, 3);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, "有效標題");
  assert.equal(items[0].score, null, "score <= 0 must be normalized to null");
  assert.equal(items[1].score, null, "negative score must be normalized to null");
  assert.ok(!formatMetaLine(items[0]).includes("0分"));
  assert.ok(!formatMetaLine(items[1]).includes("-5分"));
});

test("Medium (4x2) and Large (4x4) fit vertical height budgets, have full-row trailing spacers, and Small avoids left bar squeeze", () => {
  const { createWidget } = loadWidgetModule();

  // Medium (4x2): titleSize 13.5, total height <= 152pt, trailing row.addSpacer() on every row
  const wMed = createWidget(
    { payload: SAMPLE_PAYLOAD, fromCache: false, error: null },
    "medium",
    createMockRuntime({ now: new Date("2027-01-01T21:00:00+08:00") })
  );
  const medNodes = collectNodes(wMed);
  const medStoryRows = medNodes.stacks.filter((s) => s.url && s.url.includes("?story="));
  assert.equal(medStoryRows.length, 2);
  for (const row of medStoryRows) {
    const lastChild = row.children[row.children.length - 1];
    assert.deepEqual(lastChild, { kind: "spacer", length: null }, "Story row must end with flexible row.addSpacer() for full-width tap target");
  }
  const medTitleNodes = medNodes.texts.filter((t) => t.text.includes("Technoprobe") || t.text.includes("加拿大汽車關稅"));
  assert.equal(medTitleNodes.length, 2);
  for (const tn of medTitleNodes) {
    assert.equal(tn.lineLimit, 2);
    assert.equal(tn.font.size, 13.5, `Medium titleSize should be tightened to 13.5pt, got ${tn.font.size}`);
  }
  const medEstimatedHeight = estimateNodeHeight(wMed);
  assert.ok(medEstimatedHeight <= 152, `Medium estimated height ${medEstimatedHeight.toFixed(1)}pt exceeds 152pt compact device budget`);

  // Large (4x4): 4 rows, titleSize 13.5, trailing spacers, <= 311pt
  const wLg = createWidget(
    { payload: SAMPLE_PAYLOAD, fromCache: false, error: null },
    "large",
    createMockRuntime({ now: new Date("2027-01-01T21:00:00+08:00") })
  );
  const lgNodes = collectNodes(wLg);
  const lgStoryRows = lgNodes.stacks.filter((s) => s.url && s.url.includes("?story="));
  assert.equal(lgStoryRows.length, 4);
  for (const row of lgStoryRows) {
    const lastChild = row.children[row.children.length - 1];
    assert.deepEqual(lastChild, { kind: "spacer", length: null });
  }
  const lgEstimatedHeight = estimateNodeHeight(wLg);
  assert.ok(lgEstimatedHeight <= 311, `Large estimated height ${lgEstimatedHeight.toFixed(1)}pt exceeds 311pt SE budget`);

  // Small (2x2): no fixed-width left vertical bar squeezing title column
  const wSm = createWidget(
    { payload: SAMPLE_PAYLOAD, fromCache: false, error: null },
    "small",
    createMockRuntime({ now: new Date("2027-01-01T21:00:00+08:00") })
  );
  const smNodes = collectNodes(wSm);
  const tallBars = smNodes.stacks.filter((s) => s.size && s.size.width === 3 && s.size.height >= 20);
  assert.equal(tallBars.length, 0, "Small widget must not have fixed-height vertical left bar squeezing title width");
  const smTitle = smNodes.texts.find((t) => t.text.includes("Technoprobe"));
  assert.ok(smTitle);
  assert.equal(smTitle.lineLimit, 3);
  assert.equal(wSm.url, "https://yikai02.github.io/news-dashboard/?story=lead-2");
  const smEstimatedHeight = estimateNodeHeight(wSm);
  assert.ok(smEstimatedHeight <= 141, `Small estimated height ${smEstimatedHeight.toFixed(1)}pt exceeds 141pt SE budget`);
});

test("supports all widget families: accessoryRectangular, accessoryInline, accessoryCircular, and extraLarge", () => {
  const { createWidget } = loadWidgetModule();
  const baseResult = { payload: SAMPLE_PAYLOAD, fromCache: false, error: null };

  // accessoryRectangular: transparent bg, 1 story, lineLimit 2
  const wRect = createWidget(baseResult, "accessoryRectangular", createMockRuntime());
  assert.equal(wRect.backgroundColor, null);
  assert.equal(wRect.url, "https://yikai02.github.io/news-dashboard/?story=lead-2");
  const rectTitle = collectNodes(wRect).texts.find((t) => t.text.includes("Technoprobe"));
  assert.ok(rectTitle);
  assert.equal(rectTitle.lineLimit, 2);

  // accessoryInline: transparent bg, 1 single-line text
  const wInline = createWidget(baseResult, "accessoryInline", createMockRuntime());
  assert.equal(wInline.backgroundColor, null);
  assert.equal(wInline.url, "https://yikai02.github.io/news-dashboard/?story=lead-2");
  const inlineTexts = collectNodes(wInline).texts;
  assert.equal(inlineTexts.length, 1);
  assert.equal(inlineTexts[0].lineLimit, 1);
  assert.ok(inlineTexts[0].text.includes("Technoprobe"));

  // accessoryCircular: transparent bg, compact centered brand + indicator
  const wCirc = createWidget(baseResult, "accessoryCircular", createMockRuntime());
  assert.equal(wCirc.backgroundColor, null);
  assert.equal(wCirc.url, "https://yikai02.github.io/news-dashboard/?story=lead-2");
  const circTexts = collectNodes(wCirc).texts;
  assert.ok(circTexts.length >= 1 && circTexts.length <= 2);

  // extraLarge (iPad): 6 stories with deepLink rows and trailing spacers
  const wXL = createWidget(baseResult, "extraLarge", createMockRuntime());
  const xlRows = collectNodes(wXL).stacks.filter((s) => s.url && s.url.includes("?story="));
  assert.equal(xlRows.length, 6, `Expected 6 stories in extraLarge widget, got ${xlRows.length}`);
  for (const row of xlRows) {
    assert.deepEqual(row.children[row.children.length - 1], { kind: "spacer", length: null });
  }
});

test("Wave 2 UX: stale cross-day MM/DD HH:MM label, daytime >6h amber tint, compact section tags, and args.widgetParameter", () => {
  const { createWidget, formatUpdatedLabel, parseWidgetParameter } = loadWidgetModule();

  // Cross-day stale cache label includes MM/DD HH:MM
  const daytimeNextDay = new Date("2027-01-02T15:00:00+08:00");
  const staleLabel = formatUpdatedLabel(SAMPLE_PAYLOAD, true, daytimeNextDay);
  assert.match(staleLabel, /快取\s*01\/01\s+20:30/);

  // Daytime >6h old -> amber color on timestamp
  const wStale = createWidget(
    { payload: SAMPLE_PAYLOAD, fromCache: true, error: "offline" },
    "medium",
    createMockRuntime({ now: daytimeNextDay })
  );
  const staleTsNode = collectNodes(wStale).texts.find((t) => t.text.includes("01/01 20:30"));
  assert.ok(staleTsNode, "Expected cross-day timestamp text node");
  assert.equal(staleTsNode.textColor?.light?.hex, "#B45309", "Daytime >6h stale timestamp should be tinted amber");

  // Same-day fresh (within 2h) -> normal muted color, HH:MM format
  const freshNow = new Date("2027-01-01T21:15:00+08:00");
  assert.equal(formatUpdatedLabel(SAMPLE_PAYLOAD, false, freshNow), "20:30 更新");
  const wFresh = createWidget(
    { payload: SAMPLE_PAYLOAD, fromCache: false, error: null },
    "medium",
    createMockRuntime({ now: freshNow })
  );
  const freshTsNode = collectNodes(wFresh).texts.find((t) => t.text === "20:30 更新");
  assert.ok(freshTsNode);
  assert.equal(freshTsNode.textColor?.light?.hex, "#6E727D");

  // Compact section tags (商科 / ESG / 深度) rendered in Large widget
  const wLg = createWidget(
    { payload: SAMPLE_PAYLOAD, fromCache: false, error: null },
    "large",
    createMockRuntime({ now: freshNow })
  );
  const lgTexts = collectNodes(wLg).texts.map((t) => t.text);
  assert.ok(lgTexts.some((t) => t.includes("商科")), "Expected 商科 section tag");
  assert.ok(lgTexts.some((t) => t.includes("ESG")), "Expected ESG section tag");
  assert.ok(lgTexts.some((t) => t.includes("深度")), "Expected 深度 section tag");

  // args.widgetParameter parsing & section filtering
  assert.deepEqual(parseWidgetParameter("esg,medium"), { section: "esg", previewSize: "medium" });
  assert.deepEqual(parseWidgetParameter("deep"), { section: "deep", previewSize: null });
  assert.deepEqual(parseWidgetParameter("business_tech, large"), { section: "business_tech", previewSize: "large" });

  const wEsg = createWidget(
    { payload: SAMPLE_PAYLOAD, fromCache: false, error: null },
    "medium",
    createMockRuntime({ now: freshNow, widgetParameter: "esg" })
  );
  const esgNodes = collectNodes(wEsg);
  const esgRows = esgNodes.stacks.filter((s) => s.url && s.url.includes("?story="));
  assert.deepEqual(
    esgRows.map((r) => r.url),
    [
      "https://yikai02.github.io/news-dashboard/?story=other-1",
      "https://yikai02.github.io/news-dashboard/?story=other-3",
    ]
  );
  assert.ok(esgNodes.texts.some((t) => t.text.includes("ESG")));
});

test("loadNewsPayload writes valid cache, refuses to overwrite cache with empty stories [], and degrades cleanly offline", async () => {
  const { loadNewsPayload, createWidget } = loadWidgetModule();
  const files = new Map([["/cache/kyles-news-widget-cache.json", JSON.stringify(SAMPLE_PAYLOAD)]]);
  const mockFm = {
    cacheDirectory: () => "/cache",
    joinPath: (a, b) => `${a}/${b}`,
    fileExists: (p) => files.has(p),
    readString: (p) => files.get(p),
    writeString: (p, v) => files.set(p, v),
  };

  // Empty stories array from upstream must NOT wipe existing valid cache
  const emptyResult = await loadNewsPayload({
    fetchJson: async () => ({ updatedAt: "2027-01-02 08:00", stories: [] }),
    fileManager: mockFm,
  });
  assert.equal(emptyResult.fromCache, true);
  assert.equal(emptyResult.payload.stories.length, SAMPLE_PAYLOAD.stories.length);
  assert.equal(JSON.parse(files.get("/cache/kyles-news-widget-cache.json")).stories.length, SAMPLE_PAYLOAD.stories.length);

  // Valid fresh payload writes cache
  const freshPayload = { ...SAMPLE_PAYLOAD, updatedAt: "2027-01-02 08:00" };
  const okResult = await loadNewsPayload({
    fetchJson: async () => freshPayload,
    fileManager: mockFm,
  });
  assert.equal(okResult.fromCache, false);
  assert.equal(JSON.parse(files.get("/cache/kyles-news-widget-cache.json")).updatedAt, "2027-01-02 08:00");

  // Cold-start offline without cache degrades cleanly
  const emptyFm = {
    cacheDirectory: () => "/cache",
    joinPath: (a, b) => `${a}/${b}`,
    fileExists: () => false,
    readString: () => "",
    writeString: () => {},
  };
  const coldResult = await loadNewsPayload({
    fetchJson: async () => { throw new Error("offline"); },
    fileManager: emptyFm,
  });
  assert.equal(coldResult.payload, null);
  const w = createWidget(coldResult, "medium", createMockRuntime());
  const nodes = collectNodes(w);
  assert.equal(w.url, "https://yikai02.github.io/news-dashboard/");
  assert.ok(nodes.texts.some((t) => t.text.includes("暫無法連線")));
  assert.ok(!nodes.texts.some((t) => /undefined|null/.test(t.text)));
});

test("widget removes dead palette.ink2 and wraps Scriptable entrypoint in try/finally Script.complete()", async () => {
  const src = fs.readFileSync(WIDGET_PATH, "utf8");
  assert.ok(!src.includes("ink2"), "Dead palette.ink2 must be removed");

  // Simulate Scriptable runtime where Request.loadJSON throws AND ListWidget throws -> Script.complete() MUST still fire
  let completed = false;
  const rt = createMockRuntime();
  class ExplodingWidget extends rt.ListWidget {
    constructor() {
      super();
      throw new Error("simulated widget crash");
    }
  }
  const sandbox = {
    Script: {
      setWidget() {},
      complete() { completed = true; },
    },
    ListWidget: ExplodingWidget,
    Color: rt.Color,
    Font: rt.Font,
    Size: rt.Size,
    config: { runsInWidget: true, widgetFamily: "medium" },
    args: { widgetParameter: "esg" },
    FileManager: {
      local: () => ({
        cacheDirectory: () => "/cache",
        joinPath: (a, b) => `${a}/${b}`,
        fileExists: () => false,
        readString: () => "",
        writeString: () => {},
      }),
    },
    Request: class {
      async loadJSON() { throw new Error("offline"); }
    },
    Date,
    Math,
    JSON,
    Array,
    Map,
    Set,
    Error,
    Number,
    String,
    Boolean,
    encodeURIComponent,
  };
  vm.runInNewContext(src, sandbox);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(completed, true, "Script.complete() must run inside finally even when widget build throws");

  // Also test nighttime quiet window does NOT tint amber, corrupt cache & writeString error, and in-app preview size
  const { isPayloadStale, loadNewsPayload } = loadWidgetModule();
  assert.equal(isPayloadStale(SAMPLE_PAYLOAD, new Date("2027-01-02T04:00:00+08:00")), false, "Quiet window 04:00 TPE should not tint amber");
  assert.equal(isPayloadStale(SAMPLE_PAYLOAD, new Date("2027-01-02T15:00:00+08:00")), true, "Daytime >6h stale should tint amber");

  const corruptFm = {
    cacheDirectory: () => "/cache",
    joinPath: (a, b) => `${a}/${b}`,
    fileExists: () => true,
    readString: () => "{corrupt-json",
    writeString: () => { throw new Error("disk full"); },
  };
  const writeErrRes = await loadNewsPayload({
    fetchJson: async () => SAMPLE_PAYLOAD,
    fileManager: corruptFm,
  });
  assert.equal(writeErrRes.fromCache, false);
  assert.ok(writeErrRes.payload);

  const corruptFallback = await loadNewsPayload({
    fetchJson: async () => { throw new Error("offline"); },
    fileManager: corruptFm,
  });
  assert.equal(corruptFallback.payload, null);

  // Simulate in-app preview with args.widgetParameter = "esg,large" -> calls presentLarge()
  let presentedLarge = false;
  let completedPreview = false;
  class PreviewWidget extends rt.ListWidget {
    async presentLarge() { presentedLarge = true; }
    async presentMedium() {}
  }
  const previewSandbox = {
    Script: {
      setWidget() {},
      complete() { completedPreview = true; },
    },
    ListWidget: PreviewWidget,
    Color: rt.Color,
    Font: rt.Font,
    Size: rt.Size,
    config: { runsInWidget: false, widgetFamily: null },
    args: { widgetParameter: "esg,large" },
    FileManager: {
      local: () => ({
        cacheDirectory: () => "/cache",
        joinPath: (a, b) => `${a}/${b}`,
        fileExists: () => false,
        readString: () => "",
        writeString: () => {},
      }),
    },
    Request: class {
      async loadJSON() { return SAMPLE_PAYLOAD; }
    },
    Date, Math, JSON, Array, Map, Set, Error, Number, String, Boolean, encodeURIComponent,
  };
  vm.runInNewContext(src, previewSandbox);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(presentedLarge, true, "In-app preview should honor previewSize from args.widgetParameter");
  assert.equal(completedPreview, true);
});
