# Kyle's News iPhone Focus News Widget Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a zero-dependency iPhone Scriptable "Pure Focus Headlines" widget for Kyle's News (`yikai02/news-dashboard`) paired with `?story=<id>` deep-link focusing in `public/app.js`, verified by automated tests and deployed to GitHub Pages.

**Architecture:** The Scriptable script (`public/widget/kyles-news-widget.js`) fetches the live `daily_news.json` directly from GitHub Pages with timeout and local cache fallback, renders adaptive Editorial layouts across Small/Medium/Large/Lock Screen widgets, and links each headline to `https://yikai02.github.io/news-dashboard/?story=<id>`. The web app (`public/app.js`) reads `?story=` on startup, smoothly scrolls to and highlights the target story card after data loads (both SSR and dynamic render paths), and silently stays on the homepage if the story has rotated out.

**Tech Stack:** Vanilla JavaScript (ES2020+, Scriptable iOS runtime), Node.js built-in `node:test` runner for automated verification, existing GitHub Pages + Service Worker (`public/sw.js`).

**Spec:** `docs/superpowers/specs/2027-01-01-iphone-focus-news-widget-design.md`

## Global Constraints

- Zero external npm or runtime dependencies; `public/widget/kyles-news-widget.js` must be copy-paste runnable directly inside iOS Scriptable.
- Do not modify `scripts/fetch_news.py` or the 14x/day Cloudflare Workers / GitHub Actions scraping pipeline.
- Visual palette must match `public/tokens.css` Editorial theme: warm paper light (`#FAF7F2`, surface `#F3EFE7`, ink `#1A1D24`, muted `#6E727D`, rule `#DEDAD0`, accent `#2A7B52`) and dark charcoal (`#17181C`, surface `#202229`, ink `#ECEAE4`, muted `#9BA0AD`, rule `#323540`, accent `#55B884`) via `Color.dynamic(light, dark)`.
- Medium (`4×2`) shows exactly up to 2 headlines (prioritizing `leadIds`, `lineLimit = 2`); Small (`2×2`) shows 1 headline (`lineLimit = 3`); Large (`4×4`) shows up to 4 headlines (`lineLimit = 2`); `accessoryRectangular` shows 1 headline (`lineLimit = 2`).
- After `git push` deployment, run `scripts/notify.sh` per repository `AGENTS.md`.

## Review Focus

- **Offline / HTTP error with existing cache:** Widget must fall back to local cached JSON and label header with `快取` + timestamp instead of showing an error or blank screen — pinned in Task 1 (`tests/widget.test.mjs`).
- **Cold-start offline (no cache & network throws):** Widget must render a branded, readable fallback card linking to `https://yikai02.github.io/news-dashboard/` with zero uncaught exceptions — pinned in Task 1 (`tests/widget.test.mjs`).
- **Malformed / empty payload (`stories: []`, missing `leadIds`, missing title/source/score):** Must filter invalid items, never print `"undefined"` or `"null"`, and degrade safely — pinned in Task 1 (`tests/widget.test.mjs`).
- **45+ char CJK titles & special characters in `story.id`:** Must clamp lines via `lineLimit`, apply `minimumScaleFactor`, and URL-encode `story.id` via `encodeURIComponent` — pinned in Task 1 (`tests/widget.test.mjs`).
- **Stale / rotated `?story=<id>` or SSR-matched load in `public/app.js`:** Must focus & expand on valid ID in both SSR and dynamic paths, silently stay on homepage when ID is missing, and remove `story` query param on tab navigation — pinned in Task 2 (`tests/deeplink.test.mjs`).

---

### Task 1: Scriptable Focus Headlines Widget (`public/widget/kyles-news-widget.js`)

**Files:**
- Create: `public/widget/kyles-news-widget.js`
- Create: `tests/widget.test.mjs`

**Interfaces:**
- Consumes: `https://yikai02.github.io/news-dashboard/daily_news.json` schema (`updatedAt`, `generatedAt`, `leadIds`, `stories[].{id, title, source, score, url}`).
- Produces:
  - Standalone Scriptable script executed when `typeof Script !== "undefined" && typeof ListWidget !== "undefined"`.
  - Node-testable CommonJS exports (only when `typeof module !== "undefined" && module.exports`):
    - `selectFocusStories(payload, maxCount)` → `Array<{ id, title, source, score, url, deepLink }>`
    - `formatUpdatedLabel(payload, fromCache)` → `string`
    - `buildDeepLink(storyId)` → `string`
    - `loadNewsPayload(deps)` → `Promise<{ payload, fromCache, error }>`
    - `createWidget(data, widgetFamily, runtime)` → `ListWidget`

- [ ] **Step 1: Write failing tests in `tests/widget.test.mjs`**

Create `tests/widget.test.mjs` using `node:test` and `node:assert/strict` with lightweight Scriptable runtime mocks (`MockListWidget`, `MockStack`, `MockText`, `MockColor`, `MockFont`, `MockFileManager`) covering:
- `test_select_focus_stories_prioritizes_lead_ids_and_deduplicates` (verifies `leadIds` order first, then fills remaining from `stories` without duplicates, builds `?story=` deep-link with `encodeURIComponent`).
- `test_select_focus_stories_handles_malformed_and_empty_payloads` (null payload, missing `leadIds`, missing title/source/score never produce `"undefined"`/`"null"`).
- `test_medium_large_small_lockscreen_layouts_and_line_limits` (verifies exact item counts `2 / 4 / 1 / 1`, `lineLimit` `2 / 2 / 3 / 2`, per-row `url` set on medium & large, `widget.url` set on small/lockscreen, `refreshAfterDate` set ~15 min ahead, and long 50-char CJK titles get clamped cleanly).
- `test_offline_uses_cached_payload_and_marks_cache_label` (network rejects, cached file exists → renders stories with `快取` in header label).
- `test_cold_start_offline_renders_graceful_fallback` (network rejects, no cache → no throw, renders readable fallback message and links to homepage).

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/widget.test.mjs`
Expected: FAIL (`Cannot find module '../public/widget/kyles-news-widget.js'`)

- [ ] **Step 3: Implement `public/widget/kyles-news-widget.js`**

Implement the zero-dependency Scriptable widget with:
- Constants: `SITE_URL = "https://yikai02.github.io/news-dashboard/"`, `DATA_URL = "https://yikai02.github.io/news-dashboard/daily_news.json"`, `CACHE_FILENAME = "kyles-news-widget-cache.json"`, `TIMEOUT_SECONDS = 8`, `REFRESH_MINUTES = 15`.
- Theme tokens matching `public/tokens.css` via `Color.dynamic(new Color(light), new Color(dark))`.
- `selectFocusStories(payload, maxCount)`: prioritizes valid stories matching `payload.leadIds`, fills remaining slots from `payload.stories`, trims whitespace, validates non-empty title, generates `deepLink = buildDeepLink(story.id)`.
- `formatUpdatedLabel(payload, fromCache)`: extracts `HH:MM` from `updatedAt` or `generatedAt`, formats as `"HH:MM 更新"` or `"快取 HH:MM"`.
- `loadNewsPayload(deps)`: attempts HTTP GET with timeout, caches valid JSON to local FileManager on success, falls back to local cache on error, never throws.
- `createWidget(result, widgetFamily, runtime)`: renders `small`, `medium`, `large`, and `accessoryRectangular` cleanly with hairline rules, printer's green vertical lead bar (`▍` / accent bar), strict `lineLimit` + `minimumScaleFactor`, per-row `row.url` on medium/large, and branded offline fallback when `stories.length === 0`.
- Top-level entrypoint guarded by `if (typeof Script !== "undefined" && typeof ListWidget !== "undefined")` supporting both Home Screen (`Script.setWidget(widget)`) and in-app preview (`widget.presentMedium()`).

- [ ] **Step 4: Run tests and syntax check**

Run: `node --check public/widget/kyles-news-widget.js && node --test tests/widget.test.mjs`
Expected: PASS (all 5 test cases pass, 0 syntax errors)

- [ ] **Step 5: Commit Task 1**

```bash
git add public/widget/kyles-news-widget.js tests/widget.test.mjs
git commit -m "feat(widget): add iPhone Scriptable focus headlines widget with tests"
```

---

### Task 2: Deep-Link `?story=<id>` Support in `public/app.js` & Cache Busting

**Files:**
- Modify: `public/app.js:480-505` (add `targetStoryId: ""` to `state`)
- Modify: `public/app.js:2965-3060` (`syncUrlState` deletes `story` on user navigation; `readUrlState` parses `?story=<id>` and defaults tab to `"all"` when `?story=` is present without explicit `tab`)
- Modify: `public/app.js:4435-4470` (call `focusTargetStory()` after both `ssrMatchesDefault` and `renderAll()` branches in `loadNewsData()`)
- Modify: `public/index.html:1646` (update `./app.js?v=<sha256[:8]>` hash to match updated `public/app.js`)
- Modify: `public/sw.js:2` (bump `CACHE_NAME` from `kyles-news-shell-v5` to `kyles-news-shell-v6`)
- Create: `tests/deeplink.test.mjs`

**Interfaces:**
- Consumes: `?story=<id>` query parameter produced by `buildDeepLink(storyId)` in Task 1.
- Produces: Deep-link scroll, mobile perspective expansion, and `.story-kbd-focus` highlight on matching `article[data-story-id]` in `public/app.js`, with silent no-op fallback if the story ID no longer exists in the current edition.

- [ ] **Step 1: Write failing test in `tests/deeplink.test.mjs`**

Create `tests/deeplink.test.mjs` using `node:test` and `node:assert/strict` that inspects and executes the `?story=` deep-link contract in `public/app.js` (loading `public/app.js` in a minimal mock DOM `vm` sandbox):
- `test_valid_story_param_scrolls_highlights_and_expands_perspective` (when `window.location.search = "?story=s9064ef97"`, after `daily_news.json` loads in both SSR-matched and dynamic paths, `scrollIntoView` is called on matching `article[data-story-id="s9064ef97"]`, `.story-kbd-focus` is added, and mobile perspective panel `data-open` becomes `"true"`).
- `test_missing_or_rotated_story_param_fails_silently` (when `?story=nonexistent_old_id`, zero errors thrown, homepage remains rendered normally).
- `test_sync_url_state_clears_story_param_on_navigation` (switching tab clears `?story=` via `history.replaceState`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/deeplink.test.mjs`
Expected: FAIL (`targetStoryId` / `focusTargetStory` not implemented yet)

- [ ] **Step 3: Implement `?story=<id>` handling in `public/app.js`, update asset hash in `public/index.html`, and bump `public/sw.js`**

- In `public/app.js`:
  - Add `targetStoryId: ""` to `state`.
  - In `readUrlState()`: read `params.get("story")`; validate safe non-empty string (`^[A-Za-z0-9_-]{1,64}$`), set `state.targetStoryId`, and if no explicit `tab`/`view`/`section` param was passed, keep `state.tab = "all"`.
  - In `syncUrlState()`: call `url.searchParams.delete("story")` when syncing tab/filter changes.
  - Add `focusTargetStory()`: look up `article[data-story-id="${CSS.escape(sid)}"]`; if not found, clear `state.targetStoryId = ""` and return silently; if found, clear `state.targetStoryId = ""`, add `sid` to `state.expandedPerspectives`, update the card's `[data-toggle-perspective]` button (`aria-expanded="true"`, label `"收合"`) and `.perspective-panel__body` (`data-open="true"`), add `.story-kbd-focus`, call `card.scrollIntoView({ behavior: "smooth", block: "center" })`, and remove `.story-kbd-focus` after 4500 ms.
  - Call `focusTargetStory()` inside `loadNewsData()` immediately after the `if (ssrMatchesDefault) { ... } else { ... }` block.
- Update `./app.js?v=<8-char-sha256>` in `public/index.html` and bump `CACHE_NAME` in `public/sw.js` to `"kyles-news-shell-v6"`.

- [ ] **Step 4: Run full verification suite**

Run: `node --check public/app.js && node --check public/sw.js && node --test tests/widget.test.mjs tests/deeplink.test.mjs`
Expected: PASS (all tests pass, 0 syntax errors)

- [ ] **Step 5: Commit Task 2**

```bash
git add public/app.js public/index.html public/sw.js tests/deeplink.test.mjs
git commit -m "feat(app): support ?story= deep-link focus for iPhone widget"
```

---

### Task 3: Live Deploy, Post-Deploy Verification & Completion Notification

**Files:**
- Commit spec & plan docs (`docs/superpowers/specs/2027-01-01-iphone-focus-news-widget-design.md`, `docs/superpowers/plans/2027-01-01-iphone-focus-news-widget.md`) if desired, or keep repo clean.

- [ ] **Step 1: Verify clean git state & push to `origin main`**

Run: `git status --short && git push origin main`
Expected: Push succeeds cleanly to `yikai02/news-dashboard`.

- [ ] **Step 2: Verify live GitHub Pages deployment**

Run: Wait for GitHub Pages deploy (check `gh run list --limit 3` or poll HTTP 200 on `https://yikai02.github.io/news-dashboard/widget/kyles-news-widget.js`).
Expected: `HTTP/2 200` returning the deployed Scriptable widget script.

- [ ] **Step 3: Send ntfy completion notification (per `AGENTS.md`)**

Run: `"/Users/jiangyikai/Documents/Antigravity/新聞儀表板/scripts/notify.sh" "Antigravity 任務完成" "新聞儀表板已更新並部署完畢，點擊直接查看！"`
Expected: Exit code 0.
