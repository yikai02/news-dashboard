// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-green; icon-glyph: newspaper;

/**
 * Kyle's News — iPhone Focus Headlines Widget (Scriptable)
 *
 * Reads live daily_news.json directly from GitHub Pages
 * (Taipei active window 08:00–20:30, 4x/day Cloudflare scheduled + manual refresh; 20:30–08:00 quiet window).
 * Zero external dependencies, automatic light/dark Editorial palette, local cache fallback.
 *
 * Widget Parameter (`args.widgetParameter`):
 *   - Section focus: "esg", "deep", "business_tech" (aliases: "biz", "tech", "all")
 *   - In-app preview size: "small", "medium", "large", "extraLarge", "lock" / "accessoryRectangular",
 *     "inline" / "accessoryInline", "circular" / "accessoryCircular"
 *   - Combined: e.g. "esg,medium" or "deep,large"
 *
 * Install URL: https://yikai02.github.io/news-dashboard/widget/kyles-news-widget.js
 */

const SITE_URL = "https://yikai02.github.io/news-dashboard/";
const DATA_URL = "https://yikai02.github.io/news-dashboard/daily_news.json";
const CACHE_FILENAME = "kyles-news-widget-cache.json";
const TIMEOUT_SECONDS = 8;
const REFRESH_MINUTES = 15;
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

const SECTION_META = {
  business_tech: { tag: "商科", header: "商科財經", shortHeader: "商科", tab: "business_tech" },
  esg: { tag: "ESG", header: "ESG 永續", shortHeader: "ESG", tab: "esg" },
  deep: { tag: "深度", header: "深度專題", shortHeader: "深度", tab: "deep" },
};

const SECTION_ALIASES = {
  esg: "esg",
  deep: "deep",
  business_tech: "business_tech",
  business: "business_tech",
  biz: "business_tech",
  tech: "business_tech",
};

const PREVIEW_SIZE_ALIASES = {
  small: "small",
  medium: "medium",
  large: "large",
  extralarge: "extraLarge",
  xl: "extraLarge",
  accessoryrectangular: "accessoryRectangular",
  lock: "accessoryRectangular",
  rectangular: "accessoryRectangular",
  accessoryinline: "accessoryInline",
  inline: "accessoryInline",
  accessorycircular: "accessoryCircular",
  circular: "accessoryCircular",
};

function buildDeepLink(storyId) {
  const cleanId = typeof storyId === "string" ? storyId.trim() : "";
  if (!cleanId) return SITE_URL;
  return `${SITE_URL}?story=${encodeURIComponent(cleanId)}`;
}

function buildHeaderUrl(section) {
  const meta = section ? SECTION_META[section] : null;
  return meta ? `${SITE_URL}?tab=${encodeURIComponent(meta.tab)}` : SITE_URL;
}

function parseWidgetParameter(rawParam) {
  const out = { section: null, previewSize: null };
  if (typeof rawParam !== "string" || !rawParam.trim()) return out;
  const tokens = rawParam
    .trim()
    .toLowerCase()
    .split(/[,;\s|]+/)
    .filter(Boolean);

  for (const tok of tokens) {
    if (!out.section && Object.prototype.hasOwnProperty.call(SECTION_ALIASES, tok)) {
      out.section = SECTION_ALIASES[tok];
      continue;
    }
    if (!out.previewSize && Object.prototype.hasOwnProperty.call(PREVIEW_SIZE_ALIASES, tok)) {
      out.previewSize = PREVIEW_SIZE_ALIASES[tok];
    }
  }
  return out;
}

function normalizeStory(raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = typeof raw.title === "string" ? raw.title.replace(/\s+/g, " ").trim() : "";
  if (!title) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const source = typeof raw.source === "string" ? raw.source.trim() : "";
  const section = typeof raw.section === "string" ? raw.section.trim().toLowerCase() : "";
  const sectionTag = SECTION_META[section] ? SECTION_META[section].tag : "";
  const scoreNum =
    typeof raw.score === "number" && Number.isFinite(raw.score) && raw.score > 0
      ? Math.round(raw.score)
      : null;
  const url = typeof raw.url === "string" && /^https?:\/\//i.test(raw.url.trim()) ? raw.url.trim() : SITE_URL;
  return {
    id,
    title,
    source,
    section,
    sectionTag,
    score: scoreNum,
    url,
    deepLink: buildDeepLink(id),
  };
}

function selectFocusStories(payload, maxCount = 2, options = {}) {
  if (!payload || typeof payload !== "object") return [];
  const rawStories = Array.isArray(payload.stories) ? payload.stories : [];
  if (rawStories.length === 0) return [];

  const targetSection =
    typeof options === "string"
      ? options.trim().toLowerCase()
      : options && typeof options.section === "string"
        ? options.section.trim().toLowerCase()
        : "";

  const byId = new Map();
  const normalizedList = [];
  for (const raw of rawStories) {
    const item = normalizeStory(raw);
    if (!item) continue;
    if (targetSection && item.section !== targetSection) continue;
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

function getTaipeiParts(nowDate) {
  const dt = nowDate instanceof Date && Number.isFinite(nowDate.getTime()) ? nowDate : new Date();
  const shifted = new Date(dt.getTime() + TAIPEI_OFFSET_MS);
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(shifted.getUTCDate()).padStart(2, "0");
  const hour = shifted.getUTCHours();
  return { yyyy, mm, dd, hour, mmdd: `${mm}/${dd}` };
}

function parsePayloadDate(payload) {
  if (!payload || typeof payload !== "object") {
    return { date: null, mmdd: "", hhmm: "" };
  }

  let mmdd = "";
  let hhmm = "";
  const candidates = [payload.updatedAt, payload.generatedAt];
  for (const c of candidates) {
    if (typeof c !== "string") continue;
    const full = c.match(/(\d{4})-(\d{2})-(\d{2})(?:T|\s)(\d{2}:\d{2})/);
    if (full) {
      if (!mmdd) mmdd = `${full[2]}/${full[3]}`;
      if (!hhmm) hhmm = full[4];
      break;
    }
    const timeOnly = c.match(/(?:T|\s)(\d{2}:\d{2})/);
    if (timeOnly && !hhmm) {
      hhmm = timeOnly[1];
    }
  }

  let date = null;
  if (typeof payload.generatedAt === "string" && payload.generatedAt.trim()) {
    const parsed = new Date(payload.generatedAt.trim());
    if (Number.isFinite(parsed.getTime())) date = parsed;
  }
  if (!date && typeof payload.updatedAt === "string") {
    const m = payload.updatedAt.trim().match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})$/);
    if (m) {
      const parsed = new Date(`${m[1]}T${m[2]}:00+08:00`);
      if (Number.isFinite(parsed.getTime())) date = parsed;
    }
  }

  return { date, mmdd, hhmm };
}

function isPayloadStale(payload, now = new Date()) {
  const parsed = parsePayloadDate(payload);
  if (!parsed.date) return false;
  const nowDate = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date();
  const tpe = getTaipeiParts(nowDate);
  // 白天活躍時段（08:00–21:59 台北時間）若逾 6 小時未更新則以琥珀色提示
  if (tpe.hour < 8 || tpe.hour >= 22) return false;
  const ageHours = (nowDate.getTime() - parsed.date.getTime()) / 3600000;
  return Number.isFinite(ageHours) && ageHours > 6;
}

function formatUpdatedLabel(payload, fromCache = false, now = new Date()) {
  const parsed = parsePayloadDate(payload);
  const nowDate = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date();
  const tpeToday = getTaipeiParts(nowDate);
  const isCrossDay = Boolean(parsed.mmdd && parsed.mmdd !== tpeToday.mmdd);
  const ageHours = parsed.date ? (nowDate.getTime() - parsed.date.getTime()) / 3600000 : null;
  const showDate = Boolean(parsed.mmdd && parsed.hhmm && (isCrossDay || (ageHours !== null && ageHours > 6)));

  if (fromCache) {
    if (showDate) return `快取 ${parsed.mmdd} ${parsed.hhmm}`;
    return parsed.hhmm ? `快取 ${parsed.hhmm}` : "離線快取";
  }
  if (isCrossDay && parsed.mmdd && parsed.hhmm) {
    return `${parsed.mmdd} ${parsed.hhmm}`;
  }
  return parsed.hhmm ? `${parsed.hhmm} 更新` : "即時版";
}

function formatMetaLine(story) {
  const parts = [];
  if (story.sectionTag) parts.push(story.sectionTag);
  if (story.source) parts.push(story.source);
  if (story.score !== null && story.score > 0) parts.push(`${story.score}分`);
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
    if (fresh && typeof fresh === "object" && Array.isArray(fresh.stories) && fresh.stories.length > 0) {
      if (fm && cachePath) {
        try {
          fm.writeString(cachePath, JSON.stringify(fresh));
        } catch (_writeErr) {
          // Non-fatal cache write error
        }
      }
      return { payload: fresh, fromCache: false, error: null };
    }
    throw new Error("empty or invalid payload");
  } catch (err) {
    if (fm && cachePath && fm.fileExists(cachePath)) {
      try {
        const raw = fm.readString(cachePath);
        const cached = JSON.parse(raw);
        if (cached && typeof cached === "object" && Array.isArray(cached.stories) && cached.stories.length > 0) {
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
    muted: dyn("#6E727D", "#9BA0AD"),
    rule: dyn("#DEDAD0", "#323540"),
    accent: dyn("#2A7B52", "#55B884"),
    amber: dyn("#B45309", "#F59E0B"),
  };
}

function addHairline(parent, color, SizeCtor) {
  const line = parent.addStack();
  line.layoutHorizontally();
  line.backgroundColor = color;
  line.size = new SizeCtor(0, 1);
  line.addSpacer();
}

function addStoryRow(parent, story, opts, palette, FontCtor) {
  const row = parent.addStack();
  row.layoutHorizontally();
  row.topAlignContent();
  row.spacing = opts.showRank ? opts.markerGap : 0;
  if (opts.assignRowUrl) {
    row.url = story.deepLink;
  }

  if (opts.showRank) {
    const rankNum = String((opts.rankIndex || 0) + 1).padStart(2, "0");
    const rankEl = row.addText(rankNum);
    rankEl.font = FontCtor.boldMonospacedSystemFont(opts.rankSize || 10.5);
    rankEl.textColor = palette.accent;
    rankEl.lineLimit = 1;
  }

  const col = row.addStack();
  col.layoutVertically();
  col.spacing = opts.colSpacing !== undefined ? opts.colSpacing : 1.5;

  const titleEl = col.addText(story.title);
  titleEl.font = FontCtor.semiboldSystemFont(opts.titleSize);
  titleEl.textColor = palette.ink;
  titleEl.lineLimit = opts.lineLimit;
  titleEl.minimumScaleFactor = 0.85;

  const detailParts = [];
  if (story.source) detailParts.push(story.source);
  if (story.score !== null && story.score > 0) detailParts.push(`${story.score}分`);
  const detailText = detailParts.join(" · ");

  if (story.sectionTag || detailText) {
    const metaRow = col.addStack();
    metaRow.layoutHorizontally();
    metaRow.centerAlignContent();
    metaRow.spacing = 3;

    if (story.sectionTag) {
      const tagEl = metaRow.addText(story.sectionTag);
      tagEl.font = FontCtor.boldSystemFont(opts.metaSize);
      tagEl.textColor = story.section === "esg" ? palette.accent : palette.muted;
      tagEl.lineLimit = 1;
    }

    if (detailText) {
      const restEl = metaRow.addText(story.sectionTag ? `· ${detailText}` : detailText);
      restEl.font = FontCtor.mediumSystemFont(opts.metaSize);
      restEl.textColor = palette.muted;
      restEl.lineLimit = 1;
      restEl.minimumScaleFactor = 0.82;
    }
  }

  // 尾端彈性留白確保短標題整列寬度皆可點擊跳轉深層連結
  row.addSpacer();
}

function getHeaderBrandText(family, section) {
  const meta = section ? SECTION_META[section] : null;
  if (family === "small") {
    return meta ? `▪ KYLE'S · ${meta.shortHeader}` : "▪ KYLE'S NEWS";
  }
  return meta ? `KYLE'S NEWS · ${meta.header}` : "KYLE'S NEWS · 焦點頭條";
}

function createWidget(result, widgetFamily = "medium", runtime = {}) {
  const ListWidgetCtor = runtime.ListWidget || ListWidget;
  const ColorCtor = runtime.Color || Color;
  const FontCtor = runtime.Font || Font;
  const SizeCtor = runtime.Size || Size;
  const now = runtime.now instanceof Date ? runtime.now : new Date();
  const rawParam =
    runtime.widgetParameter !== undefined
      ? runtime.widgetParameter
      : typeof args !== "undefined" && args
        ? args.widgetParameter
        : "";
  const parsedParam = parseWidgetParameter(rawParam);
  const focusSection = parsedParam.section;

  const family = widgetFamily || "medium";
  const palette = buildPalette(ColorCtor);
  const widget = new ListWidgetCtor();
  widget.refreshAfterDate = new Date(now.getTime() + REFRESH_MINUTES * 60 * 1000);

  const isAccessory =
    family === "accessoryRectangular" ||
    family === "accessoryInline" ||
    family === "accessoryCircular";

  if (!isAccessory) {
    widget.backgroundColor = palette.paper;
  }

  const payload = result && result.payload ? result.payload : null;
  const fromCache = Boolean(result && result.fromCache);
  const maxCount =
    family === "extraLarge"
      ? 6
      : family === "large"
        ? 4
        : family === "medium"
          ? 2
          : 1;
  const stories = selectFocusStories(payload, maxCount, { section: focusSection });
  const headerUrl = buildHeaderUrl(focusSection);

  // Lock Screen: Inline
  if (family === "accessoryInline") {
    const lead = stories[0] || null;
    widget.url = lead ? lead.deepLink : headerUrl;
    const prefix = focusSection && SECTION_META[focusSection] ? SECTION_META[focusSection].shortHeader : "焦點";
    const line = widget.addText(lead ? `${prefix}｜${lead.title}` : "KYLE'S NEWS · 點此查看新聞");
    line.font = FontCtor.semiboldSystemFont(12);
    line.lineLimit = 1;
    line.minimumScaleFactor = 0.8;
    return widget;
  }

  // Lock Screen: Circular
  if (family === "accessoryCircular") {
    const lead = stories[0] || null;
    widget.url = lead ? lead.deepLink : headerUrl;
    widget.setPadding(2, 2, 2, 2);
    const badge = focusSection && SECTION_META[focusSection] ? SECTION_META[focusSection].shortHeader : "KN";
    const top = widget.addText(badge);
    top.font = FontCtor.boldSystemFont(12);
    top.lineLimit = 1;
    if (typeof top.centerAlignText === "function") top.centerAlignText();

    const sub = widget.addText(lead && lead.score > 0 ? `${lead.score}分` : stories.length > 0 ? "頭條" : "離線");
    sub.font = FontCtor.mediumSystemFont(10);
    sub.lineLimit = 1;
    if (typeof sub.centerAlignText === "function") sub.centerAlignText();
    return widget;
  }

  // Lock Screen: Rectangular
  if (family === "accessoryRectangular") {
    widget.setPadding(2, 2, 2, 2);
    const lead = stories[0] || null;
    widget.url = lead ? lead.deepLink : headerUrl;
    const lockTag = focusSection && SECTION_META[focusSection] ? SECTION_META[focusSection].shortHeader : "焦點";

    const head = widget.addText(`KYLE'S NEWS · ${lockTag}`);
    head.font = FontCtor.boldSystemFont(10);
    head.lineLimit = 1;

    widget.addSpacer(2);

    const body = widget.addText(lead ? lead.title : "暫無法連線，點此開啟新聞儀表板");
    body.font = FontCtor.semiboldSystemFont(12.5);
    body.lineLimit = 2;
    body.minimumScaleFactor = 0.85;
    return widget;
  }

  // Home Screen Widgets (Small / Medium / Large / extraLarge)
  if (family === "medium") {
    widget.setPadding(8, 12, 8, 12);
  } else if (family === "small") {
    widget.setPadding(11, 11, 11, 11);
  } else if (family === "extraLarge") {
    widget.setPadding(12, 16, 12, 16);
  } else {
    widget.setPadding(11, 13, 11, 13);
  }

  const stale = isPayloadStale(payload, now);
  const tsColor = stale ? palette.amber : palette.muted;
  const updatedText = formatUpdatedLabel(payload, fromCache, now);

  // Header bar
  const header = widget.addStack();
  header.layoutHorizontally();
  header.centerAlignContent();
  if (family !== "small") {
    header.url = headerUrl;
  }

  const brand = header.addText(getHeaderBrandText(family, focusSection));
  brand.font = FontCtor.boldSystemFont(family === "small" ? 10 : family === "medium" ? 10.5 : 11);
  brand.textColor = palette.accent;
  brand.lineLimit = 1;

  if (family !== "small") {
    header.addSpacer();
    const updated = header.addText(updatedText);
    updated.font = FontCtor.regularMonospacedSystemFont(family === "medium" ? 9.5 : 10);
    updated.textColor = tsColor;
    updated.lineLimit = 1;
  }

  widget.addSpacer(family === "medium" ? 3 : 4);
  addHairline(widget, palette.rule, SizeCtor);
  widget.addSpacer(family === "medium" ? 4 : 5);

  if (stories.length === 0) {
    widget.url = headerUrl;
    const emptyMsg = focusSection
      ? `目前尚無「${SECTION_META[focusSection]?.header || focusSection}」新聞`
      : "暫無法連線或尚無焦點資料";
    const msg = widget.addText(emptyMsg);
    msg.font = FontCtor.semiboldSystemFont(13.5);
    msg.textColor = palette.ink;
    msg.lineLimit = 2;

    widget.addSpacer(4);

    const sub = widget.addText("點此直接開啟 Kyle's News 網站");
    sub.font = FontCtor.systemFont(11.5);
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
        titleSize: 13.5,
        metaSize: 9.5,
        lineLimit: 3,
        colSpacing: 2,
        showRank: false,
        assignRowUrl: false,
      },
      palette,
      FontCtor
    );
    widget.addSpacer();
    const foot = widget.addText(updatedText);
    foot.font = FontCtor.regularMonospacedSystemFont(9.5);
    foot.textColor = tsColor;
    foot.lineLimit = 1;
    return widget;
  }

  if (family === "extraLarge") {
    widget.url = headerUrl;
    const grid = widget.addStack();
    grid.layoutHorizontally();
    grid.topAlignContent();
    grid.spacing = 16;

    const leftStories = stories.slice(0, 3);
    const rightStories = stories.slice(3, 6);
    const xlRowOpts = {
      titleSize: 13.5,
      metaSize: 10,
      lineLimit: 2,
      colSpacing: 2,
      showRank: true,
      rankSize: 10.5,
      markerGap: 6,
      assignRowUrl: true,
    };

    const renderColumn = (items, rankOffset) => {
      const col = grid.addStack();
      col.layoutVertically();
      for (let i = 0; i < items.length; i++) {
        addStoryRow(col, items[i], { ...xlRowOpts, rankIndex: rankOffset + i }, palette, FontCtor);
        if (i < items.length - 1) {
          col.addSpacer(6);
          addHairline(col, palette.rule, SizeCtor);
          col.addSpacer(6);
        }
      }
      col.addSpacer();
    };

    renderColumn(leftStories, 0);
    if (rightStories.length > 0) {
      renderColumn(rightStories, 3);
    }
    widget.addSpacer();
    return widget;
  }

  // Medium (2 items, <=152pt compact height budget) & Large (4 items, <=311pt)
  widget.url = headerUrl;
  const rowOpts =
    family === "large"
      ? {
          titleSize: 13.5,
          metaSize: 10,
          lineLimit: 2,
          colSpacing: 2,
          showRank: true,
          rankSize: 10.5,
          markerGap: 6,
          assignRowUrl: true,
        }
      : {
          titleSize: 13.5,
          metaSize: 10,
          lineLimit: 2,
          colSpacing: 1.5,
          showRank: true,
          rankSize: 10.5,
          markerGap: 6,
          assignRowUrl: true,
        };

  for (let i = 0; i < stories.length; i++) {
    addStoryRow(widget, stories[i], { ...rowOpts, rankIndex: i }, palette, FontCtor);
    if (i < stories.length - 1) {
      const gap = family === "large" ? 5 : 3;
      widget.addSpacer(gap);
      addHairline(widget, palette.rule, SizeCtor);
      widget.addSpacer(gap);
    }
  }
  widget.addSpacer();
  return widget;
}

async function presentPreview(widget, family) {
  const map = {
    small: "presentSmall",
    medium: "presentMedium",
    large: "presentLarge",
    extraLarge: "presentExtraLarge",
    accessoryRectangular: "presentAccessoryRectangular",
    accessoryInline: "presentAccessoryInline",
    accessoryCircular: "presentAccessoryCircular",
  };
  const method = map[family] || "presentMedium";
  if (typeof widget[method] === "function") {
    await widget[method]();
  } else if (typeof widget.presentMedium === "function") {
    await widget.presentMedium();
  }
}

// Node.js test exports (ignored in iOS Scriptable where `module` is undefined)
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    SITE_URL,
    DATA_URL,
    CACHE_FILENAME,
    SECTION_META,
    buildDeepLink,
    parseWidgetParameter,
    selectFocusStories,
    parsePayloadDate,
    isPayloadStale,
    formatUpdatedLabel,
    formatMetaLine,
    loadNewsPayload,
    createWidget,
    presentPreview,
  };
}

// Scriptable iOS entry point (protected by try/finally Script.complete())
if (typeof Script !== "undefined" && typeof ListWidget !== "undefined") {
  (async () => {
    try {
      const rawParam = typeof args !== "undefined" && args ? args.widgetParameter : "";
      const parsedParam = parseWidgetParameter(rawParam);
      const result = await loadNewsPayload();
      const runsInWidget = typeof config !== "undefined" && Boolean(config.runsInWidget);
      const family = runsInWidget
        ? (config.widgetFamily || "medium")
        : (parsedParam.previewSize || (typeof config !== "undefined" && config.widgetFamily) || "medium");
      const widget = createWidget(result, family, { widgetParameter: rawParam });
      if (runsInWidget) {
        Script.setWidget(widget);
      } else {
        await presentPreview(widget, family);
      }
    } catch (_err) {
      // Avoid unhandled rejection inside iOS WidgetKit extension; finally guarantees Script.complete()
    } finally {
      Script.complete();
    }
  })();
}
