# Kyle's News iPhone 焦點新聞小工具 — 設計規格（Short Design）

- **日期**：2027-01-01
- **專案**：`/Users/jiangyikai/Documents/Antigravity/新聞儀表板` (`yikai02/news-dashboard`)
- **規模**：小型改動（新增 1 支 Scriptable 腳本 ＋ 微調 `public/app.js` 深層連結與快取版本）

## 目的與背景

讓使用者在 iPhone 主畫面（及鎖定畫面）不需開啟 Mac、不需額外維護雲端伺服器，即可直接看到 Kyle's News 每日自動更新 14 次的「今日焦點頭條」，點選任一頭條即可直達 Kyle's News 網站並自動定位至該則報導的完整摘要與多方視角。

## 方案比較與選擇

- **排除**：原生 SwiftUI WidgetKit App（本機無完整 Xcode，且免費 Apple ID 每 7 天過期需重簽）。
- **方案 A**：零改動原站，Scriptable 腳本直讀 `daily_news.json`，點標題跳轉原始媒體網址。
- **方案 B（已選定）**：Scriptable 腳本直讀 `daily_news.json`，並在原站 `public/app.js` 補上 `?story=<id>` 深層連結定位，點頭條直接開自己的 Kyle's News 並展開定位該篇報導。

## 目標（Goals）

1. **零相依 Scriptable 小工具**：建立 `public/widget/kyles-news-widget.js`，部署後可透過 `https://yikai02.github.io/news-dashboard/widget/kyles-news-widget.js` 直接在 iPhone 開啟複製。
2. **純焦點頭條四尺寸自適應**（重心為中型 4×2）：
   - `medium`（4×2）：頂部 `KYLE'S NEWS · 焦點頭條` ＋ 更新時間，下方 **2 則**焦點頭條（優先依 `leadIds` 排序，每則最多 2 行標題 ＋ 來源與評分）。
   - `small`（2×2）：精簡報頭 ＋ 第 **1 則**焦點頭條（最多 3 行標題 ＋ 來源與評分）。
   - `large`（4×4）：報頭 ＋ 更新時間 ＋ **4 則**焦點頭條（每則最多 2 行標題 ＋ 來源與評分）。
   - `accessoryRectangular`（鎖定畫面）：`KYLE'S NEWS` ＋ 第 **1 則**頭條（最多 2 行）。
3. **Editorial 視覺一致性**：對齊 `public/tokens.css` 的暖紙淺色（`#FAF7F2`）／深炭深色（`#17181C`）報版底色、墨色文字與印刷墨綠強調色（`#2A7B52` / `#55B884`），使用 `Color.dynamic(light, dark)` 自動跟隨 iOS 深淺色模式。
4. **原站深層連結（`?story=<id>`）**：
   - 點小工具頂部開啟 `https://yikai02.github.io/news-dashboard/`。
   - 點任一頭條開啟 `https://yikai02.github.io/news-dashboard/?story=<encodeURIComponent(id)>`。
   - `public/app.js` 載入並渲染完成後（涵蓋 SSR 與動態渲染兩條路徑），若找到對應 `article[data-story-id]`，自動展開該則手機版多方視角面板、平滑捲動至視口中央，並短暫套用既有的 `.story-kbd-focus` 印刷墨綠外框。
   - 若該則新聞因換期已下架，靜默停留在首頁「今日焦點頭條」，不顯示錯誤。
5. **高可靠性與完整驗證**：
   - 網路請求設逾時（8 秒）並內建本機 JSON 快取；斷網／錯誤時降級顯示快取並標註「快取」，冷啟動斷網亦呈現乾淨提示卡片而非空白報錯。
   - 嚴格過濾殘缺資料、強制 `lineLimit` 防止長標題擠壓版面。
   - 上線前透過 Node.js 自動化測試完整驗證小工具與深層連結邏輯；部署後執行 `scripts/notify.sh`。

## 非目標（Non-goals）與底線（Anti-goals）

- **Non-goals**：不修改 `scripts/fetch_news.py` 爬蟲與自動更新排程；不在純焦點版加入大盤行情或 30 秒速讀。
- **Anti-goals**：不得破壞現有新聞儀表板任何既有功能；不得因斷網、殘缺 JSON 或 40+ 字長標題導致小工具白屏、報錯或版面擠出。
