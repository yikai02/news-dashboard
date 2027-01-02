# 現代商業與深度時事新聞儀表板 (Kyle's News Dashboard)

靜態資料驅動、高質感 Editorial 排版之台灣正體中文財經、科技、ESG 與深度公共議題新聞儀表板。

- **線上網址**：`https://yikai02.github.io/news-dashboard/`
- **自動化更新排程**：
  - **活躍窗（台北時間 `08:00–20:30`）**：由 Cloudflare Workers 每日 4 次準點觸發 GitHub Actions（`08:00` 美股收盤、`09:45` 台股開盤與游庭皓直播後、`14:00` 台股收盤、`20:30` 晚間要聞與永久歸檔），另支援前端點擊「↻ 更新」透過 `POST /api/refresh` 即時觸發（具備 15 分鐘成功冷卻、4 分鐘失敗退避與 15 秒 Edge Lock）。
  - **夜間靜默窗（台北時間 `20:30–08:00`）**：不排程例行抓取；GitHub Actions 內建 2 組零過期兜底備援（UTC `02:15`／`13:15`），並依台北時段套用差異化新鮮度門檻（`<08:00` 容忍 `12h`、`08:00–13:00` `2h`、`13:00+` `6h`），避免夜間排程延遲產生誤報。
- **分區導覽**：全部總覽、市場數據、商業與科技、ESG 與環境、深度專題、歷史歸檔，支援深／淺色報版主題切換與按月分片之永久歷史歸檔。

---

## 核心特色

1. **白名單來源（嚴格排除政論八卦與瑣碎社會案件）**：
   - **商業與總經**：WSJ、CNBC、經濟日報、鉅亨網 Anue、Yahoo 奇摩財經、中央社、自由財經。
   - **科技與創新**：TechNews 科技新報、iThome、科技報橘。
   - **ESG 與永續金融**：FT Climate Capital、ESG Today、ESG News、The Guardian 氣候與能源、今周刊 ESG、環境資訊中心、EnergyTrend、Mongabay。
   - **深度公共議題**：報導者 (The Reporter)、公視新聞網 (PNN 議題中心)、關鍵評論網。
2. **四維度重要性漏斗**：
   - 跨媒體共鳴度 (35%)、實質結構影響 (35%)、數據事實密度 (20%)、時效持久度 (10%)。
3. **事實查核與多方視角對比**：
   - `core_facts`（客觀數據事實）、`media_perspectives`（多方媒體角度對照）、`unverified_notice`（單一匿名來源提醒）。
4. **原生首圖提取與數據帳本備援**：
   - 提取原始網頁 `<meta property="og:image">`，無首圖時自動呈現結構化關鍵數據帳本。
5. **市場數據與總經指標看板**：
   - 台美股熱力圖、總經殖利率與匯率、商品行情與即時報價同步。
6. **Hallmark Editorial 雙主題設計系統與 PWA**：
   - 暖紙淺色與深炭深色主題自動記憶與跟隨系統，搭配 Service Worker 離線快取。
7. **月分片永久歷日新聞歸檔**：
   - 寫入 `public/archive/index.json` 與 `public/archive/YYYY-MM.json`（已封存歷史月份維持零異動等冪性），前端支援跨月搜尋與 ESG 子構面篩選。

---

## iPhone Scriptable 焦點頭條小工具

- **腳本位址**：`https://yikai02.github.io/news-dashboard/widget/kyles-news-widget.js`
- **支援尺寸**：主畫面 `Small (2×2)`、`Medium (4×2)`、`Large (4×4)`、`extraLarge (iPad 8×4)`，以及鎖定畫面 `accessoryRectangular`、`accessoryInline`、`accessoryCircular`。
- **UX 特色**：
  - 自動跟隨 iOS 深／淺色報版配色、整列可點擊直達 `?story=<id>` 深層連結。
  - 每則頭條附緊湊分區標籤（`商科`／`ESG`／`深度`），離線自動降級至本機快取（且拒絕以空陣列覆寫有效快取）。
  - 跨日或過期快取顯示 `MM/DD HH:MM`，白天活躍時段若逾 6 小時未更新以琥珀色提示。
- **`widgetParameter` 參數用法**（在 iOS 小工具編輯頁面的「Parameter」欄位填入）：
  - 專注特定分區：`esg`、`deep`、`business_tech`（可用別名 `biz`、`tech`）。
  - App 內預覽指定尺寸：`small`、`medium`、`large`、`extraLarge`、`lock`、`inline`、`circular`。
  - 組合寫法：例如 `esg,medium`、`deep,large`（以逗號或空白分隔）。

---

## 本地開發、測試與預覽

```bash
# 安裝依賴（主要採用 Python 標準庫，安裝 tzdata 確保時區精確）
pip install -r requirements.txt

# 執行抓取與同步渲染
python3 scripts/fetch_news.py

# 啟動本地靜態預覽
python3 -m http.server 8080 --directory public
```

### 自動化測試與語法檢查

```bash
# 語法檢查
node --check public/app.js
node --check public/sw.js
node --check public/widget/kyles-news-widget.js
node --check cloudflare-worker/worker.js
python3 -m py_compile scripts/fetch_news.py

# 執行全部 Node.js 單元測試（Worker、Widget、Deep-link、Frontend UX）
node --test tests/*.test.mjs

# 執行 Python 後端單元測試
python3 -m unittest discover -s tests -v
```

---

## GitHub Actions 自動化與 Cloudflare Worker 設定

1. 在儲存庫頁面點擊 **Settings** -> **Pages**，於 **Source** 選擇 **GitHub Actions**。
2. Cloudflare Worker（`cloudflare-worker/worker.js`）負責台北時間 `08:00`、`09:45`、`14:00`、`20:30` 四次準點觸發，並提供受白名單保護之 `POST /api/refresh` 與 `GET /api/refresh/status`（本地測試時可於 Worker 環境變數設定 `ALLOW_LOCALHOST="true"` 才開放 `localhost` CORS）。
3. 推送至 `main` 或建立 Pull Request 時，workflow 會自動執行 Node.js 與 Python 測試把關；純文件／測試／Worker 變更已納入 `paths-ignore`，不會觸發全量新聞抓取。
