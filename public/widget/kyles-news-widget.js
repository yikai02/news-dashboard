// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-green; icon-glyph: newspaper;

/**
 * Kyle's News — iPhone Focus Headlines Widget (Scriptable)
 *
 * Reads live daily_news.json directly from GitHub Pages (updated 14x/day in the cloud).
 * Zero external dependencies, automatic light/dark Editorial palette, local cache fallback.
 *
 * Install URL: https://yikai02.github.io/news-dashboard/widget/kyles-news-widget.js
 */

const SITE_URL = "https://yikai02.github.io/news-dashboard/";
const DATA_URL = "https://yikai02.github.io/news-dashboard/daily_news.json";
const CACHE_FILENAME = "kyles-news-widget-cache.json";
const TIMEOUT_SECONDS = 8;
const REFRESH_MINUTES = 15;

function buildDeepLink(storyId) {
  const cleanId = typeof storyId === "string" ? storyId.trim() : "";
  if (!cleanId) return SITE_URL;
  return `${SITE_URL}?story=${encodeURIComponent(cleanId)}`;
}

function normalizeStory(raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = typeof raw.title === "string" ? raw.title.replace(/\s+/g, " ").trim() : "";
  if (!title) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const source = typeof raw.source === "string" ? raw.source.trim() : "";
  const scoreNum = typeof raw.score === "number" && Number.isFinite(raw.score) ? Math.round(raw.score) : null;
  const url = typeof raw.url === "string" && /^https?:\/\//i.test(raw.url.trim()) ? raw.url.trim() : SITE_URL;
  return {
    id,
    title,
    source,
    score: scoreNum,
    url,
    deepLink: buildDeepLink(id),
  };
}

function selectFocusStories(payload, maxCount = 2) {
  if (!payload || typeof payload !== "object") return [];
  const rawStories = Array.isArray(payload.stories) ? payload.stories : [];
  if (rawStories.length === 0) return [];

  const byId = new Map();
  const normalizedList = [];
  for (const raw of rawStories) {
    const item = normalizeStory(raw);
    if (!item) continue;
    normalizedList.push(item);
    if (item.id && !byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }

  const picked = [];
  const seen = new Set();
  const leadIds = Array.isArray(payload.leadIds) ? payload.leadIds : [];

  for (const lid of leadIds) {
    if (picked.length >= maxCount) break;
    if (typeof lid !== "string") continue;
    const key = lid.trim();
    const hit = byId.get(key);
    if (hit && !seen.has(hit.id)) {
      seen.add(hit.id);
      picked.push(hit);
    }
  }

  for (const item of normalizedList) {
    if (picked.length >= maxCount) break;
    const dedupKey = item.id || item.title;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    picked.push(item);
  }

  return picked;
}

function extractTimeHHMM(payload) {
  if (!payload || typeof payload !== "object") return "";
  const candidates = [payload.updatedAt, payload.generatedAt];
  for (const c of candidates) {
    if (typeof c !== "string") continue;
    const m = c.match(/(?:T|\s)(\d{2}:\d{2})/);
    if (m) return m[1];
  }
  return "";
}

function formatUpdatedLabel(payload, fromCache = false) {
  const hhmm = extractTimeHHMM(payload);
  if (fromCache) {
    return hhmm ? `快取 ${hhmm}` : "離線快取";
  }
  return hhmm ? `${hhmm} 更新` : "即時版";
}

function formatMetaLine(story) {
  const parts = [];
  if (story.source) parts.push(story.source);
  if (story.score !== null) parts.push(`${story.score}分`);
  return parts.join(" · ");
}

async function loadNewsPayload(deps = {}) {
  const fm = deps.fileManager || (typeof FileManager !== "undefined" ? FileManager.local() : null);
  const cachePath = fm ? fm.joinPath(fm.cacheDirectory(), CACHE_FILENAME) : null;

  const fetchJson =
    deps.fetchJson ||
    (async () => {
      const req = new Request(`${DATA_URL}?t=${Math.floor(Date.now() / 60000)}`);
      req.timeoutInterval = TIMEOUT_SECONDS;
      req.headers = { "Cache-Control": "no-cache" };
      return await req.loadJSON();
    });

  try {
    const fresh = await fetchJson();
    if (fresh && typeof fresh === "object" && Array.isArray(fresh.stories)) {
      if (fm && cachePath) {
        try {
          fm.writeString(cachePath, JSON.stringify(fresh));
        } catch (_writeErr) {
          // Non-fatal cache write error
        }
      }
      return { payload: fresh, fromCache: false, error: null };
    }
    throw new Error("invalid payload");
  } catch (err) {
    if (fm && cachePath && fm.fileExists(cachePath)) {
      try {
        const raw = fm.readString(cachePath);
        const cached = JSON.parse(raw);
        if (cached && typeof cached === "object") {
          return {
            payload: cached,
            fromCache: true,
            error: err ? String(err.message || err) : "offline",
          };
        }
      } catch (_readErr) {
        // Fall through to cold-start fallback
      }
    }
    return {
      payload: null,
      fromCache: false,
      error: err ? String(err.message || err) : "offline",
    };
  }
}

function buildPalette(ColorCtor) {
  const dyn = (lightHex, darkHex) => ColorCtor.dynamic(new ColorCtor(lightHex), new ColorCtor(darkHex));
  return {
    paper: dyn("#FAF7F2", "#17181C"),
    ink: dyn("#1A1D24", "#ECEAE4"),
    ink2: dyn("#3A3E48", "#C8C6BE"),
    muted: dyn("#6E727D", "#9BA0AD"),
    rule: dyn("#DEDAD0", "#323540"),
    accent: dyn("#2A7B52", "#55B884"),
  };
}

function addHairline(parent, color, SizeCtor) {
  const line = parent.addStack();
  line.layoutHorizontally();
  line.backgroundColor = color;
  line.size = new SizeCtor(0, 1);
  line.addSpacer();
}

function addStoryRow(parent, story, opts, palette, FontCtor, SizeCtor) {
  const row = parent.addStack();
  row.layoutHorizontally();
  row.topAlignContent();
  row.spacing = opts.barGap;
  if (opts.assignRowUrl) {
    row.url = story.deepLink;
  }

  const bar = row.addStack();
  bar.backgroundColor = palette.accent;
  bar.cornerRadius = 1.5;
  bar.size = new SizeCtor(3, opts.barHeight);

  const col = row.addStack();
  col.layoutVertically();
  col.spacing = 2;

  const titleEl = col.addText(story.title);
  titleEl.font = FontCtor.semiboldSystemFont(opts.titleSize);
  titleEl.textColor = palette.ink;
  titleEl.lineLimit = opts.lineLimit;
  titleEl.minimumScaleFactor = 0.85;

  const metaText = formatMetaLine(story);
  if (metaText) {
    const metaEl = col.addText(metaText);
    metaEl.font = FontCtor.mediumSystemFont(opts.metaSize);
    metaEl.textColor = palette.muted;
    metaEl.lineLimit = 1;
    metaEl.minimumScaleFactor = 0.85;
  }
}

function createWidget(result, widgetFamily = "medium", runtime = {}) {
  const ListWidgetCtor = runtime.ListWidget || ListWidget;
  const ColorCtor = runtime.Color || Color;
  const FontCtor = runtime.Font || Font;
  const SizeCtor = runtime.Size || Size;

  const family = widgetFamily || "medium";
  const palette = buildPalette(ColorCtor);
  const widget = new ListWidgetCtor();
  widget.refreshAfterDate = new Date(Date.now() + REFRESH_MINUTES * 60 * 1000);

  const isLock = family === "accessoryRectangular";
  if (!isLock) {
    widget.backgroundColor = palette.paper;
  }

  const payload = result && result.payload ? result.payload : null;
  const fromCache = Boolean(result && result.fromCache);
  const maxCount = family === "large" ? 4 : family === "medium" ? 2 : 1;
  const stories = selectFocusStories(payload, maxCount);

  if (isLock) {
    widget.setPadding(2, 2, 2, 2);
    const lead = stories[0] || null;
    widget.url = lead ? lead.deepLink : SITE_URL;

    const head = widget.addText("KYLE'S NEWS · 焦點");
    head.font = FontCtor.boldSystemFont(10.5);
    head.lineLimit = 1;

    widget.addSpacer(2);

    const body = widget.addText(lead ? lead.title : "暫無法連線，點此開啟新聞儀表板");
    body.font = FontCtor.semiboldSystemFont(13);
    body.lineLimit = 2;
    body.minimumScaleFactor = 0.85;
    return widget;
  }

  // Home Screen Widget (Small / Medium / Large)
  if (family === "medium") {
    widget.setPadding(11, 13, 11, 13);
  } else {
    const pad = family === "small" ? 12 : 13;
    widget.setPadding(pad, pad, pad, pad);
  }

  // Header bar
  const header = widget.addStack();
  header.layoutHorizontally();
  header.centerAlignContent();
  if (family !== "small") {
    header.url = SITE_URL;
  }

  const brandText = family === "small" ? "KYLE'S NEWS" : "KYLE'S NEWS · 焦點頭條";
  const brand = header.addText(brandText);
  brand.font = FontCtor.boldSystemFont(family === "small" ? 10.5 : 11.5);
  brand.textColor = palette.accent;
  brand.lineLimit = 1;

  if (family !== "small") {
    header.addSpacer();
    const updated = header.addText(formatUpdatedLabel(payload, fromCache));
    updated.font = FontCtor.regularMonospacedSystemFont(10.5);
    updated.textColor = palette.muted;
    updated.lineLimit = 1;
  }

  widget.addSpacer(family === "medium" ? 4 : 6);
  addHairline(widget, palette.rule, SizeCtor);
  widget.addSpacer(family === "medium" ? 5 : 7);

  if (stories.length === 0) {
    widget.url = SITE_URL;
    const msg = widget.addText("暫無法連線或尚無焦點資料");
    msg.font = FontCtor.semiboldSystemFont(14);
    msg.textColor = palette.ink;
    msg.lineLimit = 2;

    widget.addSpacer(4);

    const sub = widget.addText("點此直接開啟 Kyle's News 網站");
    sub.font = FontCtor.systemFont(12);
    sub.textColor = palette.muted;
    sub.lineLimit = 1;
    widget.addSpacer();
    return widget;
  }

  if (family === "small") {
    const lead = stories[0];
    widget.url = lead.deepLink;
    addStoryRow(
      widget,
      lead,
      {
        titleSize: 14.5,
        metaSize: 10.5,
        lineLimit: 3,
        barHeight: 46,
        barGap: 7,
        assignRowUrl: false,
      },
      palette,
      FontCtor,
      SizeCtor
    );
    widget.addSpacer();
    const foot = widget.addText(formatUpdatedLabel(payload, fromCache));
    foot.font = FontCtor.regularMonospacedSystemFont(9.5);
    foot.textColor = palette.muted;
    foot.lineLimit = 1;
    return widget;
  }

  // Medium (2 items) & Large (4 items)
  widget.url = SITE_URL;
  const rowOpts =
    family === "large"
      ? { titleSize: 15, metaSize: 11, lineLimit: 2, barHeight: 36, barGap: 8, assignRowUrl: true }
      : { titleSize: 14.5, metaSize: 10.5, lineLimit: 2, barHeight: 34, barGap: 8, assignRowUrl: true };

  for (let i = 0; i < stories.length; i++) {
    addStoryRow(widget, stories[i], rowOpts, palette, FontCtor, SizeCtor);
    if (i < stories.length - 1) {
      const gap = family === "large" ? 8 : 4;
      widget.addSpacer(gap);
      addHairline(widget, palette.rule, SizeCtor);
      widget.addSpacer(gap);
    }
  }
  widget.addSpacer();
  return widget;
}

// Node.js test exports (ignored in iOS Scriptable where `module` is undefined)
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    SITE_URL,
    DATA_URL,
    CACHE_FILENAME,
    buildDeepLink,
    selectFocusStories,
    formatUpdatedLabel,
    loadNewsPayload,
    createWidget,
  };
}

// Scriptable iOS entry point
if (typeof Script !== "undefined" && typeof ListWidget !== "undefined") {
  (async () => {
    const result = await loadNewsPayload();
    const family = typeof config !== "undefined" && config.widgetFamily ? config.widgetFamily : "medium";
    const widget = createWidget(result, family);
    if (typeof config !== "undefined" && config.runsInWidget) {
      Script.setWidget(widget);
    } else {
      await widget.presentMedium();
    }
    Script.complete();
  })();
}
