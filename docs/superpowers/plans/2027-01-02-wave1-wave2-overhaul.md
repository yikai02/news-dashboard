# Kyle’s News Wave 1 & Wave 2 Overhaul Implementation Plan

> **For agentic workers:** Follow strict TDD (`test-driven-development` — failing test first, watch RED, minimal implementation, watch full suite GREEN) and `verification-before-completion` before committing on your isolated `workspace:"share"` branch.

**Goal:** Eliminate every P0/P1 defect found in the 2027-01-02 four-way audit across data pipeline, archive sharding, frontend accessibility/state, CI/CD, Cloudflare Worker, and iPhone Scriptable widget, and ship all Wave 2 (A + B) editorial UX upgrades cleanly to production.

**Architecture:** Three strictly isolated workstreams run in parallel worktrees with locked HTML/JSON/CSS interface contracts: (1) `backend-fixer` hardens `scripts/fetch_news.py`, repairs archive corruption, and updates SSR templates + `scripts/notify.sh`; (2) `frontend-ux-fixer` fixes all P0/P1 SPA/PWA/a11y/heatmap defects and implements Wave 2 UX upgrades in `public/app.js`, `public/styles.css`, `public/tokens.css`, `public/sw.js`, and `public/manifest.webmanifest`; (3) `infra-widget-fixer` fixes nightly false-alarm cron schedules, hardens `cloudflare-worker/worker.js`, and fixes/upgrades `public/widget/kyles-news-widget.js` + docs. Coordinator merges all 3 branches, regenerates live data + verifies 0-byte archive stability across consecutive runs, runs `live-verifier` + full test suites, pushes to `main`, and triggers `scripts/notify.sh`.

**Tech Stack:** Python 3 (`unittest`, stdlib HTTP/XML/JSON, Gemini REST), Vanilla ES2020 JS (`node --test`), CSS design tokens, Service Worker v7, GitHub Actions, Cloudflare Workers, iOS Scriptable.

**Spec:** Swarm audit findings `#29` (`live-verifier`), `#30` (`ux-reviewer`), `#31` (`data-auditor`), `#33` (`infra-widget-auditor`) on commit `aca9f38`.

## Global Constraints

- **Zero Count Numbers Rule:** NEVER display numeric counts on primary tabs, market scope tabs, heatmap tabs, archive section tabs, `隱藏已讀`, or export buttons. ONLY the 4 ESG sub-pillar filter buttons show `(N)` counts.
- **No Unbounded Archive Rewrites:** Closed historical monthly shards (`YYYY-MM.json` older than 7 days) must never be modified or have their `updatedAt` bumped on normal runs after the one-time `個基點` corruption repair.
- **No Secret Leakage:** Never read, print, or commit `.env.local`, `NTFY_TOPIC`, or `GITHUB_PAT`.
- **Browser / Mobile Support:** WCAG AA contrast (`>= 4.5:1`), `>= 40px` mobile touch hit areas, zero invisible Tab stops inside collapsed drawers, zero render-blocking external CSS.

## Review Focus

1. **Consecutive-run shard idempotency:** Running `fetch_news.py` twice in a row must produce 0-byte diffs on `public/archive/2026-11.json` and `public/archive/2026-12.json` and never produce `個個基點`. (Pinned in Task 1)
2. **Stale `?story=` deep link from cached iPhone widget:** Opening `/?story=nonexistent` must not silently fail or jump to top; it must check loaded archive or show a non-blocking toast with 1-tap Archive jump. (Pinned in Task 2)
3. **Offline / Lie-Fi PWA reload:** Service Worker v7 must resolve within 2.5s to cached HTML/JSON on hanging networks and never throw unhandled `TypeError` when SWR background fetch rejects offline. (Pinned in Task 2)
4. **Cloudflare Worker upstream 401/403/5xx + concurrent clicks:** `fetchLatestRun()` must fail closed (never treat error as `idle` and bypass cooldown), alert on PAT auth expiry, and deduplicate double-clicks via Cache API edge lock. (Pinned in Task 3)
5. **Nightly quiet window (`20:30–08:00` TPE):** GitHub Actions fallback `02:29–07:23` TPE must use a 12h freshness budget before 08:00 so it stops firing false-alarm failure alerts every morning. (Pinned in Task 3)

## Locked Shared Interfaces (Cross-Workstream Contracts)

- **Archive Entry Schema (`public/archive/YYYY-MM.json`):** Each day item includes `"id": story["id"]`, `"title"`, `"summary"`, `"section"`, `"source"`, `"url"`, `"score"`, `"metrics"`, `"esgDimensions"`, `"publishedAt"`.
- **30s Briefing Schema (`dailyBriefing`):** Keep `points: string[]`; add `targets: Array<{type: "story"|"tab", id?: string, tab?: string}>`. SSR & JS render `<button type="button" class="exec-briefing__btn" data-briefing-story="..." | data-briefing-tab="...">` containing `.exec-briefing__idx`, `.exec-briefing__text`, `.exec-briefing__arrow`.
- **Masthead Hide-Read Toggle:** `#hide-read-btn` (`data-toggle-hide-read`, `aria-pressed="false"`, pure text `隱藏已讀`, zero numbers) in `.utility-actions`.
- **Card Controls & Drawers:**
  - `.esg-pillar` is `<button type="button" class="esg-pillar" data-jump-esg-pillar="...">`.
  - `.cite-btn` (`data-copy-cite="{story.id}"`, text `引用`) sits beside `.bookmark-btn` in `.story-actions`.
  - `.story-meta__score` carries `role="button" aria-expanded="false" aria-controls="{drawer_id}"`.
  - `.factcheck-drawer[data-open="false"]` carries `aria-hidden="true" inert`.
  - Lead #1 hero image has `fetchpriority="high"` (eager); Lead #2 has `loading="lazy" decoding="async"`.
- **Toast & Colophon & Theme:**
  - `#toast-region` (`class="toast-region" role="status" aria-live="polite" hidden aria-hidden="true"`).
  - `#source-diagnostics-details` (`<details class="colophon__details">` wrapping `#source-status-list`, auto-`open` only if any source has error status).
  - Dark `#meta-theme-color` = `#0A0C10`; Google Fonts `<link>` loaded non-blocking via `media="print" onload="this.media='all'"` + `<noscript>`.
  - Weekday pre-open (Mon–Fri 00:00–08:59 TPE) label: `"開盤前・前日收盤"` (never `"休市中"` / `"休市收盤脈動"`).

---

### Task 1: Backend Pipeline, Archive Integrity & SSR Contract (`backend-fixer`)

**Files:**
- Create: `tests/test_fetch_news.py`
- Modify: `scripts/fetch_news.py`
- Modify: `scripts/notify.sh`

**Interfaces:**
- Produces: Clean archive shard writer (`update_archive`), idempotent `normalize_tw_terms`, date-safe `_SERIES_NUM_PREFIX_RE`, unescape-first `clean_text`, safe `apply_translation_cache`, persisted `llm_cache` + unified `gemini-2.5-flash-lite`, `fetchedAt`-checked `ndc`/`yutinghao` TTLs, updated SSR `render_html` matching Locked Shared Interfaces, hardened `scripts/notify.sh`.

- [ ] **Step 1 (RED):** Create `tests/test_fetch_news.py` testing: (1) `normalize_tw_terms("升息25個基點")` idempotency & self-heal `個個基點` -> `個基點`; (2) `clean_text("&lt;p&gt;測試&lt;/p&gt;")` strips escaped HTML tags; (3) `_SERIES_NUM_PREFIX_RE` strips `資安投資熱2/` while preserving `台積電法說1/14登場`; (4) `apply_translation_cache` does NOT mark `translated=True` when cached summary is empty and `summary_orig` is non-empty; (5) clustering does NOT merge unrelated OpenAI/Anthropic or Meta/Starcloud articles via generic 4-grams or unmasked EN tokens; (6) `llm_cache` round-trip persistence & alignment guard; (7) `ndc`/`yutinghao` TTL uses own `fetchedAt` rather than `payload.generatedAt`; (8) `update_archive` leaves unchanged closed monthly shards untouched (byte-identical) and includes `id`; (9) weekday 08:30 TPE market status emits `"開盤前・前日收盤"` not `"休市中"`; (10) `trim_complete_summary` strips `[…]`, CTA promo, bylines, never cuts mid-number; (11) `http_get` rejects `file://` URLs; (12) SSR HTML contains `inert`, `role="button"`, `fetchpriority="high"`, `#0A0C10`, `#hide-read-btn`, `#toast-region`, `data-copy-cite`, `data-briefing-story`, `colophon__details`, non-blocking Google Fonts.
- [ ] **Step 2 (Verify RED):** Run `python3 -m unittest tests/test_fetch_news.py -v` and confirm new tests fail for expected missing fixes.
- [ ] **Step 3 (GREEN):** Implement minimal, clean fixes in `scripts/fetch_news.py` and harden `scripts/notify.sh` (safe `.env.local` parsing without `source`, trim `NTFY_TOPIC`, `curl -o /dev/null`).
- [ ] **Step 4 (Verify GREEN):** Run `python3 -m py_compile scripts/fetch_news.py && bash -n scripts/notify.sh && python3 -m unittest discover -s tests -v`.
- [ ] **Step 5 (Commit):** Commit cleanly on share branch.

---

### Task 2: Frontend P0/P1 Fixes, PWA v7 & Wave 2 UX Upgrades (`frontend-ux-fixer`)

**Files:**
- Create: `tests/frontend_ux.test.mjs`
- Modify: `tests/deeplink.test.mjs`
- Modify: `public/app.js`, `public/styles.css`, `public/tokens.css`, `public/base.css`, `public/sw.js`, `public/manifest.webmanifest`

**Interfaces:**
- Consumes: Locked Shared Interfaces produced by Task 1 (`dailyBriefing.targets`, archive item `id`, `#hide-read-btn`, `#toast-region`, `.cite-btn`, `.esg-pillar`, `.factcheck-drawer[inert]`).
- Produces: Bug-free SPA (`public/app.js`), WCAG AA responsive styles (`public/styles.css`, `public/tokens.css`), Lie-Fi resilient Service Worker v7 (`public/sw.js`), compliant `manifest.webmanifest`.

- [ ] **Step 1 (RED):** Expand `tests/deeplink.test.mjs` (remove mocked success false positive, test SSR immediate focus + non-lead drawer open + stale `?story=` toast/Archive fallback) and create `tests/frontend_ux.test.mjs` covering: (1) Archive ESG pillar click has no `nextVal` ReferenceError and loads all months; (2) `setRegionVisible` syncs both `hidden` and `aria-hidden` across all regions + `#kbd-modal`; (3) collapsed `.factcheck-drawer` toggles `inert` + `aria-hidden`; (4) Archive shows honest `totalDays`/`totalItems` from `archiveIndex`, in-flight fetch dedup, query-aware ESG pillar counts; (5) YAML/MD export escapes quotes & brackets; (6) TW treemap nodes & mobile tiles include `data-quote-id`, `.TWO` maps to `TPEX-`, CNBC polling requires `updatedAny`; (7) `sw.js` v7 handles SWR offline rejection and 2.5s timeout; (8) Wave 2 UX: citation formatter, `隱藏已讀` filter (zero counts!), undo-bookmark toast, archive `is-read` update, clickable `.esg-pillar` jump, `30 秒速讀` jump buttons, Quote Modal hover tooltip math.
- [ ] **Step 2 (Verify RED):** Run `node --test tests/deeplink.test.mjs tests/frontend_ux.test.mjs` and confirm failures.
- [ ] **Step 3 (GREEN):** Implement all Wave 1 P0/P1 frontend fixes and Wave 2 A+B UX upgrades across `public/app.js`, `public/styles.css`, `public/tokens.css`, `public/base.css`, `public/sw.js`, and `public/manifest.webmanifest`.
- [ ] **Step 4 (Verify GREEN):** Run `node --check public/app.js && node --check public/sw.js && node --test tests/deeplink.test.mjs tests/frontend_ux.test.mjs`.
- [ ] **Step 5 (Commit):** Commit cleanly on share branch.

---

### Task 3: CI/CD Schedule, Cloudflare Worker Hardening & iPhone Widget (`infra-widget-fixer`)

**Files:**
- Create: `tests/worker.test.mjs`
- Modify: `.github/workflows/update_and_deploy.yml`, `cloudflare-worker/worker.js`, `public/widget/kyles-news-widget.js`, `tests/widget.test.mjs`, `README.md`, `docs/*`

**Interfaces:**
- Produces: Quiet-window-aware GitHub Actions fallback + CI test gate, fail-closed & edge-locked Cloudflare Worker, overflow-free iPhone Scriptable widget with full-row tap targets, stale timestamp indicator, section tags, and `widgetParameter` support.

- [ ] **Step 1 (RED):** Create `tests/worker.test.mjs` (testing failure backoff cooldown, fail-closed `fetchLatestRun` on 401/403/5xx + PAT ntfy alert, 15s Cache API lock, `/api/refresh/status` caching, `localhost` env gate, sanitized error payload without raw GitHub `detail`, `Retry-After` on 429) and expand `tests/widget.test.mjs` (Medium <=152pt height budget, trailing full-row spacer, empty-stories cache guard, Lock Screen/extraLarge families, `try/finally Script.complete()`, stale `MM/DD HH:MM`, section badges, `args.widgetParameter` ESG/deep filtering).
- [ ] **Step 2 (Verify RED):** Run `node --test tests/worker.test.mjs tests/widget.test.mjs` and confirm new tests fail.
- [ ] **Step 3 (GREEN):** Update `.github/workflows/update_and_deploy.yml`, `cloudflare-worker/worker.js`, `public/widget/kyles-news-widget.js`, `README.md`, and `docs/`.
- [ ] **Step 4 (Verify GREEN):** Run `node --check cloudflare-worker/worker.js && node --check public/widget/kyles-news-widget.js && node --test tests/worker.test.mjs tests/widget.test.mjs` and validate workflow YAML syntax via `python3 -c 'import yaml; ...'` (or stdlib checks).
- [ ] **Step 5 (Commit):** Commit cleanly on share branch.

---

### Task 4: Coordinator Integration, Archive Repair, Live Verification & Deploy

- [ ] Merge all 3 share branches into `main`, resolve any contract mismatch, and delete author worktrees only after merge succeeds.
- [ ] Run `python3 scripts/fetch_news.py` twice: verify `2026-11.json` & `2026-12.json` are repaired (zero `個個基點`) on run 1 and 0-byte unchanged on run 2.
- [ ] Run full verification suite (`python3 -m unittest discover -s tests -v`, `node --test tests/*.test.mjs`, syntax checks) + delegate end-to-end live/rendered verification to `@live-verifier`.
- [ ] Commit, `git fetch origin main && git rebase -X theirs origin/main && git push origin main`, check Cloudflare Worker deploy status, post `[done]` (no `@`) on swarm board, and run `scripts/notify.sh`.
