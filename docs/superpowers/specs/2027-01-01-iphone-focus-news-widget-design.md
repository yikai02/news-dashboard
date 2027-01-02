# Kyle's News iPhone 焦點新聞小工具 — 設計規格（Short Design）

- **日期**：2027-01-01（2027-01-02 Wave 2 同步更新）
- **專案**：`/Users/jiangyikai/Documents/Antigravity/新聞儀表板` (`yikai02/news-dashboard`)
- **規模**：零相依 Scriptable 腳本 ＋ 原站 `?story=<id>` 深層連結定位

## 目的與背景

讓使用者在 iPhone／iPad 主畫面及鎖定畫面不需開啟 Mac、不需額外維護雲端伺服器，即可直接看到 Kyle's News 每日更新的「今日焦點頭條」（台北活躍窗 `08:00–20:30` 由 Cloudflare Workers 每日 4 次保底排程 `08:00`、`09:45`、`14:00`、`20:30` 更新，加上網頁手動即時觸發；`20:30–08:00` 為夜間靜默窗），點選任一頭條即可直達 Kyle's News 網站並自動定位至該則報導的完整摘要與多方視角。

## 方案比較與選擇

- **排除**：原生 SwiftUI WidgetKit App（本機無完整 Xcode，且免費 Apple ID 每 7 天過期需重簽）。
- **方案 A**：零改動原站，Scriptable 腳本直讀 `daily_news.json`，點標題跳轉原始媒體網址。
- **方案 B（已選定）**：Scriptable 腳本直讀 `daily_news.json`，並在原站 `public/app.js` 補上 `?story=<id>` 深層連結定位，點頭條直接開自己的 Kyle's News 並展開定位該篇報導。

## 目標（Goals）

1. **零相依 Scriptable 小工具**：建立 `public/widget/kyles-news-widget.js`，部署後可透過 `https://yikai02.github.io/news-dashboard/widget/kyles-news-widget.js` 直接在 iPhone 開啟複製。
2. **全家族尺寸自適應與高度預算保護**（重心為中型 4×2）：
   - `medium`（4×2）：頂部 `KYLE'S NEWS · 焦點頭條`（或專注分區標題）＋ 更新時間，下方 **2 則**頭條（`titleSize: 13.5pt`、`lineLimit = 2`，總高度預算 `<= 152pt` 適配 SE／mini／6.1" 機型，每列尾端具彈性 `addSpacer()` 確保整列可點擊）。
   - `small`（2×2）：移除左側固定色條避免寬度擠壓，全寬呈現第 **1 則**焦點頭條（`lineLimit = 3`）＋ 底部時間戳。
   - `large`（4×4）：報頭 ＋ 更新時間 ＋ **4 則**焦點頭條（`titleSize: 13.5pt`、`lineLimit = 2`，總高度 `<= 311pt`）。
   - `extraLarge`（iPad 8×4）：雙欄排版呈現 **6 則**焦點頭條（每欄 3 則）。
   - 鎖定畫面透明家族：`accessoryRectangular`（1 則 2 行標題）、`accessoryInline`（單行精簡頭條）、`accessoryCircular`（分區徽章＋評分／狀態）。
3. **Wave 2 日常瀏覽 UX 與 `args.widgetParameter`**：
   - **緊湊分區標籤**：每則報導顯示 `商科`／`ESG`／`深度` 標籤（`ESG` 以印刷墨綠強調），並對 `score > 0` 防呆。
   - **過期／跨日時間提示**：跨日或過期快取顯示 `MM/DD HH:MM`，台北白天（`08:00–21:59`）若超過 6 小時未更新則以琥珀色提示。
   - **`args.widgetParameter` 參數支援**：
     - 專注分區：`"esg"`、`"deep"`、`"business_tech"`（別名 `"biz"`、`"tech"`），標頭自動切換並導向對應分區頁籤（`?tab=<section>`）。
     - App 內預覽尺寸：`"small"`、`"medium"`、`"large"`、`"extraLarge"`、`"lock"`、`"inline"`、`"circular"`。
     - 支援組合：如 `"esg,medium"`、`"deep,large"`。
4. **Editorial 視覺一致性**：對齊 `public/tokens.css` 的暖紙淺色（`#FAF7F2`）／深炭深色（`#17181C`）報版底色、墨色文字與印刷墨綠強調色（`#2A7B52` / `#55B884`）、琥珀色過期警示（`#B45309` / `#F59E0B`），使用 `Color.dynamic(light, dark)` 自動跟隨 iOS 深淺色模式。
5. **高可靠性與完整驗證**：
   - 網路請求設逾時（8 秒）並內建本機 JSON 快取；寫入快取前強制檢查 `Array.isArray(fresh.stories) && fresh.stories.length > 0`，防止空資料覆蓋既有快取；斷網／錯誤時降級顯示快取並標註「快取」，冷啟動斷網亦呈現乾淨提示卡片。
   - Scriptable 入口以 `try { ... } finally { Script.complete(); }` 保護，避免例外卡住 WidgetKit 擴充套件。
   - 驗證指令：`node --check public/widget/kyles-news-widget.js && node --test tests/widget.test.mjs`。

## 非目標（Non-goals）與底線（Anti-goals）

- **Non-goals**：不在純焦點版小工具加入大盤行情或 30 秒速讀。
- **Anti-goals**：不得破壞現有新聞儀表板任何既有功能；不得因斷網、空陣列、殘缺 JSON 或 40+ 字長標題導致小工具白屏、報錯或版面溢位。
