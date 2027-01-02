/* 現代商業與深度時事新聞儀表板 — 前端資料綁定與互動控制器 (Vanilla JS) */
(function () {
  "use strict";

  const THEME_STORAGE_KEY = "kyles-news-theme";
  const MARKETS_STORAGE_KEY = "kyles-news-hide-markets";
  const HIDE_READ_STORAGE_KEY = "kyles-news-hide-read";
  const READ_STORAGE_KEY = "kyles-news-read-v1";
  const SAVED_STORAGE_KEY = "kyles-news-saved-v1";
  const CLOUD_REFRESH_API = "https://news-dashboard-cron.yikai02.workers.dev/api/refresh";
  const SCORE_TOOLTIP =
    "綜合重要性評分（滿分 100）：跨媒體共鳴 35%＋實質結構影響 35%＋數據密度 20%＋時效持久 10%，點擊展開四維度評分拆解";

  const VALID_TABS = ["all", "markets", "business_tech", "esg", "deep", "archive"];
  const VALID_ESG_PILLARS = [
    "all",
    "E 氣候與減碳",
    "E 能源轉型與資源",
    "S 勞權與公正轉型",
    "G 永續揭露與金融",
  ];
  const SECTION_LABELS = {
    business_tech: "商業與科技",
    esg: "ESG 與環境",
    deep: "深度專題",
  };

  function getSectionLabel(section) {
    return SECTION_LABELS[section] || "商業與科技";
  }

  function normalizeSectionKey(sectionOrBool) {
    if (sectionOrBool === true || sectionOrBool === "deep") return "deep";
    if (sectionOrBool === "esg") return "esg";
    return "business_tech";
  }

  function inferClientEsgPillars(item) {
    if (!item || typeof item !== "object") return [];
    if (Array.isArray(item.esgDimensions) && item.esgDimensions.length > 0) {
      return item.esgDimensions.map((x) => String(x || "").trim()).filter(Boolean);
    }
    if (normalizeSectionKey(item.section) !== "esg") return [];
    const blob = `${item.title || ""} ${item.summary || ""} ${item.outline || ""}`;
    const out = [];
    if (
      /碳費|碳稅|碳權|碳定價|碳排|碳交易|淨零|減碳|脫碳|範疇[一二三1-3]|氣候|溫室氣體|碳關稅|碳邊境|巴黎協定|\b(?:CBAM|ETS|IPCC|UNFCCC|COP\d{2}|GHG|CCUS)\b/i.test(
        blob
      )
    ) {
      out.push("E 氣候與減碳");
    }
    if (
      /再生能源|綠電|綠能|離岸風電|風電|太陽能|儲能|電網|氫能|綠氫|地熱|生質能|永續航空燃料|循環經濟|水資源|微塑膠|生物多樣性|自然資本|森林|毀林|生態|海洋|藻礁|環評|\b(?:RE100|BESS|SAF|LCOE|PPA|EUDR)\b/i.test(
        blob
      )
    ) {
      out.push("E 能源轉型與資源");
    }
    if (
      /強迫勞動|供應鏈人權|勞工權益|勞權|勞動人權|公正轉型|移工|職安|職業安全|社區衝擊|原住民|薪資平權|多元共融|人權盡職調查|\bUFLPA\b/i.test(
        blob
      )
    ) {
      out.push("S 勞權與公正轉型");
    }
    if (
      /永續揭露|永續報告|永續分類法|綠色債券|永續債|綠色金融|永續金融|氣候金融|轉型金融|漂綠|環境監管|永續評等|永續確信|氣候揭露|\b(?:ESG|IFRS\s*S[12]|ISSB|TCFD|TNFD|CSRD|ESRS|SASB|SFDR|SBTi|GRI|DJSI)\b/i.test(
        blob
      )
    ) {
      out.push("G 永續揭露與金融");
    }
    return out;
  }

  function matchesEsgPillar(item, pillar) {
    if (!pillar || pillar === "all") return true;
    return inferClientEsgPillars(item).includes(pillar);
  }

  function getStoryCardClass(section, isRead) {
    const sec = normalizeSectionKey(section);
    const mod = sec === "esg" ? " story-card--esg" : sec === "deep" ? " story-card--deep" : "";
    return `story-card${mod}${isRead ? " is-read" : ""}`;
  }

  const SEARCH_ALIASES = {
    "s&p 500": ["s&p 500", "s&p", "spx", "標普", "標普500", "史坦普", "美股", "華爾街"],
    "s&p": ["s&p 500", "s&p", "spx", "標普", "標普500", "史坦普", "美股", "華爾街"],
    spx: ["s&p 500", "s&p", "spx", "標普", "美股"],
    "^gspc": ["s&p 500", "s&p", "標普", "美股"],
    標普: ["標普", "s&p 500", "s&p", "史坦普", "美股"],
    nasdaq: ["nasdaq", "那斯達克", "那指", "納斯達克", "美股", "科技股"],
    "^ixic": ["nasdaq", "那斯達克", "那指", "美股"],
    那斯達克: ["那斯達克", "那指", "納斯達克", "nasdaq", "科技股", "美股"],
    那斯達克指數: ["那斯達克", "那指", "納斯達克", "nasdaq", "科技股", "美股"],
    sox: ["sox", "費半", "費城半導體", "半導體"],
    "^sox": ["sox", "費半", "費城半導體", "半導體"],
    費城半導體: ["費城半導體", "費半", "sox", "半導體"],
    費城半導體指數: ["費城半導體", "費半", "sox", "半導體"],
    費半: ["費半", "費城半導體", "sox", "半導體"],
    dji: ["dji", "道瓊", "美股"],
    "^dji": ["dji", "道瓊", "美股"],
    道瓊: ["道瓊", "dji", "美股"],
    道瓊工業指數: ["道瓊", "dji", "美股"],
    "us 10y": ["us 10y", "10y", "美債", "公債", "殖利率", "債市", "聯準會", "fed"],
    us10y: ["us 10y", "10y", "美債", "公債", "殖利率", "債市", "聯準會", "fed"],
    "^tnx": ["us 10y", "美債", "公債", "殖利率", "債市"],
    "us 2y": ["us 2y", "2y", "美債", "公債", "殖利率", "聯準會", "fed"],
    us2y: ["us 2y", "2y", "美債", "公債", "殖利率", "聯準會", "fed"],
    "us 30y": ["us 30y", "30y", "美債", "公債", "殖利率", "債市"],
    us30y: ["us 30y", "30y", "美債", "公債", "殖利率", "債市"],
    美債: ["美債", "公債", "殖利率", "債市", "us 10y", "聯準會", "fed"],
    jp10y: ["jp10y", "日債", "日銀", "日本央行", "boj"],
    日債: ["日債", "日銀", "日本央行", "boj", "jp10y"],
    dxy: ["dxy", "美元", "美元指數", "匯率", "美金"],
    "dx-y.nyb": ["dxy", "美元", "美元指數", "匯率"],
    美元指數: ["美元指數", "美元", "dxy", "匯率"],
    美元: ["美元", "美元指數", "dxy", "匯率"],
    usdtwd: ["台幣", "新台幣", "匯率", "美元／台幣"],
    "twd=x": ["台幣", "新台幣", "匯率"],
    台幣: ["台幣", "新台幣", "匯率"],
    usdjpy: ["日圓", "日元", "日銀", "匯率"],
    "jpy=x": ["日圓", "日元", "日銀", "匯率"],
    日圓: ["日圓", "日元", "日銀", "匯率"],
    eurusd: ["歐元", "歐洲央行", "ecb", "匯率"],
    歐元: ["歐元", "歐洲央行", "ecb"],
    wti: ["wti", "原油", "油價", "布蘭特", "石油", "opec"],
    "cl=f": ["wti", "原油", "油價", "石油"],
    brent: ["布蘭特", "原油", "油價", "石油", "wti"],
    "bz=f": ["布蘭特", "原油", "油價", "石油"],
    布蘭特原油: ["布蘭特", "原油", "油價", "石油"],
    原油: ["原油", "油價", "石油", "wti", "布蘭特", "opec"],
    natgas: ["天然氣", "lng", "能源"],
    "ng=f": ["天然氣", "lng", "能源"],
    天然氣: ["天然氣", "lng", "能源"],
    gold: ["黃金", "金價", "貴金屬", "gold"],
    "gc=f": ["黃金", "金價", "貴金屬"],
    黃金: ["黃金", "金價", "貴金屬"],
    silver: ["白銀", "銀價", "貴金屬"],
    "si=f": ["白銀", "銀價", "貴金屬"],
    白銀: ["白銀", "銀價", "貴金屬"],
    copper: ["銅價", "期銅", "銅"],
    "hg=f": ["銅價", "期銅", "銅"],
    期銅: ["期銅", "銅價", "銅"],
    corn: ["玉米", "穀物", "農產品"],
    soybean: ["黃豆", "大豆", "農產品"],
    vix: ["vix", "恐慌", "波動", "美股"],
    "^vix": ["vix", "恐慌", "波動", "美股"],
    move: ["move", "美債", "債市", "波動"],
    "^move": ["move", "美債", "債市", "波動"],
    btc: ["比特幣", "btc", "加密貨幣"],
    "btc-usd": ["比特幣", "btc", "加密貨幣"],
    比特幣: ["比特幣", "btc", "加密貨幣"],
    ndc: ["景氣", "景氣燈號", "國發會", "台灣經濟"],
    景氣: ["景氣", "景氣燈號", "國發會", "經濟"],
    景氣燈號: ["景氣燈號", "景氣", "國發會"],
    twii: ["台股", "加權", "加權指數", "大盤", "台指"],
    "^twii": ["台股", "加權", "大盤"],
    加權指數: ["台股", "加權", "大盤"],
    twoii: ["櫃買", "otc", "台股"],
    "^twoii": ["櫃買", "otc", "台股"],
    櫃買指數: ["櫃買", "otc", "台股"],
    台股: ["台股", "加權", "大盤", "台指", "櫃買"],
    "2330": ["台積電", "2330", "tsm", "tsmc"],
    tsm: ["台積電", "2330", "tsm", "tsmc"],
    tsmc: ["台積電", "2330", "tsm", "tsmc"],
    台積電: ["台積電", "2330", "tsm", "tsmc"],
    nvda: ["輝達", "nvidia", "nvda", "黃仁勳"],
    nvidia: ["輝達", "nvidia", "nvda", "黃仁勳"],
    輝達: ["輝達", "nvidia", "nvda", "黃仁勳"],
    aapl: ["蘋果", "apple", "aapl", "iphone"],
    apple: ["蘋果", "apple", "aapl", "iphone"],
    蘋果: ["蘋果", "apple", "aapl", "iphone"],
    msft: ["微軟", "microsoft", "msft"],
    microsoft: ["微軟", "microsoft", "msft"],
    微軟: ["微軟", "microsoft", "msft"],
    goog: ["google", "alphabet", "谷歌", "goog"],
    google: ["google", "alphabet", "谷歌"],
    alphabet: ["google", "alphabet", "谷歌"],
    meta: ["meta", "臉書"],
    amzn: ["亞馬遜", "amazon", "amzn", "aws"],
    amazon: ["亞馬遜", "amazon", "amzn", "aws"],
    亞馬遜: ["亞馬遜", "amazon", "amzn", "aws"],
    tsla: ["特斯拉", "tesla", "tsla", "馬斯克"],
    tesla: ["特斯拉", "tesla", "tsla", "馬斯克"],
    特斯拉: ["特斯拉", "tesla", "tsla", "馬斯克"],
    avgo: ["博通", "broadcom", "avgo"],
    broadcom: ["博通", "broadcom", "avgo"],
    博通: ["博通", "broadcom", "avgo"],
    mu: ["美光", "micron", "hbm", "記憶體"],
    micron: ["美光", "micron", "hbm", "記憶體"],
    美光: ["美光", "micron", "hbm", "記憶體"],
    amd: ["超微", "amd"],
    超微: ["超微", "amd"],
    intc: ["英特爾", "intel", "intc"],
    intel: ["英特爾", "intel", "intc"],
    英特爾: ["英特爾", "intel", "intc"],
    asml: ["艾司摩爾", "asml", "曝光機"],
    艾司摩爾: ["艾司摩爾", "asml", "曝光機"],
    ant: ["anthropic", "claude", "ai"],
    anthropic: ["anthropic", "claude"],
    pltr: ["palantir", "pltr"],
    orcl: ["甲骨文", "oracle", "orcl"],
    甲骨文: ["甲骨文", "oracle"],
    nflx: ["netflix", "nflx", "串流"],
    brka: ["波克夏", "巴菲特", "berkshire"],
    波克夏: ["波克夏", "巴菲特", "berkshire"],
    jpm: ["摩根大通", "小摩", "jpm", "華爾街"],
    摩根大通: ["摩根大通", "小摩", "jpm"],
    gs: ["高盛", "goldman", "gs"],
    高盛: ["高盛", "goldman"],
    ms: ["摩根士丹利", "大摩"],
    摩根士丹利: ["摩根士丹利", "大摩"],
    spcx: ["spacex", "星鏈", "馬斯克"],
    "2454": ["聯發科", "2454"],
    聯發科: ["聯發科", "2454"],
    "2317": ["鴻海", "2317", "foxconn"],
    鴻海: ["鴻海", "2317", "foxconn"],
    "2308": ["台達電", "2308"],
    台達電: ["台達電", "2308"],
    "2382": ["廣達", "2382"],
    廣達: ["廣達", "2382"],
    "2303": ["聯電", "2303"],
    "3711": ["日月光", "3711", "封測"],
    "2408": ["南亞科", "記憶體", "dram"],
    "3017": ["奇鋐", "散熱", "ai伺服器"],
    "3008": ["大立光", "3008"],
    "2881": ["富邦金", "2881", "金控"],
    "2882": ["國泰金", "2882", "金控"],
    "2891": ["中信金", "2891", "金控"],
    "0050": ["0050", "台灣50", "etf", "台股"],
    "0056": ["0056", "高股息", "etf", "台股"],
    "00878": ["00878", "高股息", "etf", "台股"],
    "00919": ["00919", "高股息", "etf", "台股"],
    "006208": ["006208", "台灣50", "etf", "台股"],
    "00631l": ["00631l", "台灣50", "etf", "台股"],
    "00713": ["00713", "高股息", "etf", "台股"],
    "00881": ["00881", "科技龍頭", "etf", "台股"],
    "00662": ["00662", "nasdaq", "etf", "美股"],
    "00981a": ["00981a", "etf", "台股"],
    "009816": ["009816", "etf", "台股"],
    "00403a": ["00403a", "etf", "台股"],
    esg: ["esg", "永續", "淨零", "碳費", "cbam", "減碳", "綠能", "再生能源", "氣候", "環境"],
    永續: ["永續", "esg", "淨零", "減碳", "氣候"],
    碳費: ["碳費", "cbam", "碳權", "碳關稅", "減碳", "淨零"],
    cbam: ["cbam", "碳關稅", "碳費", "碳權", "減碳"],
  };

  const QUOTE_SEARCH_OVERRIDES = {
    sp500: { label: "S&P 500／美股", query: "S&P 500" },
    nasdaq: { label: "那斯達克／美股", query: "那斯達克" },
    sox: { label: "費半／半導體", query: "費半" },
    dji: { label: "道瓊／美股", query: "道瓊" },
    us10y: { label: "美債 10Y", query: "US 10Y" },
    us2y: { label: "美債 2Y", query: "US 2Y" },
    us30y: { label: "美債 30Y", query: "US 30Y" },
    jp10y: { label: "日債／日銀", query: "日債" },
    dxy: { label: "美元指數", query: "DXY" },
    usdtwd: { label: "台幣匯率", query: "台幣" },
    usdjpy: { label: "日圓匯率", query: "日圓" },
    eurusd: { label: "歐元匯率", query: "歐元" },
    wti: { label: "WTI 原油", query: "WTI" },
    brent: { label: "布蘭特原油", query: "原油" },
    natgas: { label: "天然氣", query: "天然氣" },
    gold: { label: "黃金", query: "黃金" },
    silver: { label: "白銀", query: "白銀" },
    copper: { label: "期銅", query: "期銅" },
    corn: { label: "玉米", query: "玉米" },
    soybean: { label: "黃豆", query: "黃豆" },
    vix: { label: "VIX 波動", query: "VIX" },
    move: { label: "美債波動", query: "MOVE" },
    btc: { label: "比特幣", query: "比特幣" },
    ndc: { label: "台灣景氣", query: "景氣" },
    twii: { label: "台股大盤", query: "台股" },
    twoii: { label: "櫃買／台股", query: "台股" },
    "2330": { label: "台積電", query: "台積電" },
    tsm: { label: "台積電", query: "台積電" },
    nvda: { label: "輝達 NVIDIA", query: "輝達" },
    aapl: { label: "蘋果 Apple", query: "蘋果" },
    msft: { label: "微軟", query: "微軟" },
    goog: { label: "Google", query: "Google" },
    amzn: { label: "亞馬遜", query: "亞馬遜" },
    tsla: { label: "特斯拉", query: "特斯拉" },
    avgo: { label: "博通", query: "博通" },
    mu: { label: "美光", query: "美光" },
    amd: { label: "超微 AMD", query: "超微" },
    intc: { label: "英特爾", query: "英特爾" },
    asml: { label: "艾司摩爾", query: "ASML" },
  };

  function getQuoteSearchSpec(item) {
    if (!item) return null;
    const idKey = String(item.id || "").toLowerCase();
    if (QUOTE_SEARCH_OVERRIDES[idKey]) return QUOTE_SEARCH_OVERRIDES[idKey];
    if (item.category === "tw_etf") {
      const code = String(item.symbol || item.id || "").replace(/\.TWO?$/i, "").trim();
      return { label: `${item.label || code}`, query: code || item.label };
    }
    const fallback = String(item.label || "")
      .replace(/\s*\([^)]*\)/g, "")
      .replace(/\*|期貨|殖利率|恐慌指數|紐約|CBOT|大盤/g, "")
      .trim()
      .split(/\s+/)[0];
    return fallback ? { label: fallback, query: fallback } : null;
  }

  function buildSearchMatcher(rawQuery) {
    const q = String(rawQuery || "").trim().toLowerCase();
    if (!q) return null;
    const norm = q.replace(/\.two?$/i, "");
    const directAliases = SEARCH_ALIASES[q] || SEARCH_ALIASES[norm];
    if (directAliases) {
      const group = Array.from(new Set([q, norm, ...directAliases]));
      return (hay) => group.some((term) => hay.includes(term));
    }
    const tokens = q.split(/\s+/).filter(Boolean);
    if (tokens.length <= 1) {
      return (hay) => hay.includes(q);
    }
    const tokenGroups = tokens.map((tok) => {
      const cleanTok = tok.replace(/\.two?$/i, "");
      const aliases = SEARCH_ALIASES[tok] || SEARCH_ALIASES[cleanTok];
      return aliases ? Array.from(new Set([tok, cleanTok, ...aliases])) : [tok];
    });
    return (hay) => tokenGroups.every((grp) => grp.some((term) => hay.includes(term)));
  }

  function preparePayloadIndex(payload) {
    if (!payload || typeof payload !== "object") return;
    if (Array.isArray(payload.stories)) {
      for (const s of payload.stories) {
        if (!s || typeof s !== "object") continue;
        s._searchHay = [
          s.title,
          s.summary,
          s.source,
          s.section,
          getSectionLabel(s.section),
          ...(Array.isArray(s.esgDimensions) ? s.esgDimensions : []),
          ...(Array.isArray(s.impactCategories) ? s.impactCategories : []),
          ...(Array.isArray(s.core_facts) ? s.core_facts.map((f) => f.text) : []),
          ...(Array.isArray(s.media_perspectives)
            ? s.media_perspectives.map((p) => `${p.media} ${p.headline} ${p.focus}`)
            : []),
        ]
          .join(" ")
          .toLowerCase();
      }
    }
    for (const it of getAllMarketItems(payload)) {
      it._searchHay = `${it.id || ""} ${it.label || ""} ${it.symbol || ""} ${it.light || ""} ${it.market || ""} ${it.categoryLabel || ""}`.toLowerCase();
    }
  }

  function prepareArchiveIndex(archive) {
    const days = Array.isArray(archive?.days) ? archive.days : [];
    for (const day of days) {
      const dateStr = String(day.date || "");
      const items = Array.isArray(day.items) ? day.items : [];
      for (const it of items) {
        const dims = inferClientEsgPillars(it);
        if (dims.length && !Array.isArray(it.esgDimensions)) {
          it.esgDimensions = dims;
        }
        it._searchHay = [
          it.title || "",
          it.outline || it.summary || "",
          it.source || "",
          it.section || "",
          getSectionLabel(it.section),
          dateStr,
          ...dims,
          ...(Array.isArray(it.metrics) ? it.metrics : []),
        ]
          .join(" ")
          .toLowerCase();
      }
    }
  }

  function fetchJsonWithMeta(url, { cache = "default", timeoutMs = 10000, signal = null } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        return Promise.reject(new DOMException("Aborted", "AbortError"));
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    return fetch(url, { cache, signal: controller.signal })
      .then(async (resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const fromOfflineCache = Boolean(
          resp.headers &&
            typeof resp.headers.get === "function" &&
            resp.headers.get("X-Kyles-Offline-Cache") === "1"
        );
        const data = await resp.json();
        return { data, fromOfflineCache };
      })
      .finally(() => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onAbort);
      });
  }

  function fetchJsonWithTimeout(url, opts = {}) {
    return fetchJsonWithMeta(url, opts).then((res) => res.data);
  }

  function loadReadSet() {
    try {
      const raw = JSON.parse(localStorage.getItem(READ_STORAGE_KEY) || "[]");
      return new Set(Array.isArray(raw) ? raw.slice(-250) : []);
    } catch (_err) {
      return new Set();
    }
  }

  function persistReadSet(setObj) {
    try {
      localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(Array.from(setObj).slice(-250)));
    } catch (_err) {
      // ignore
    }
  }

  function loadSavedMap() {
    try {
      const raw = JSON.parse(localStorage.getItem(SAVED_STORAGE_KEY) || "{}");
      return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    } catch (_err) {
      return {};
    }
  }

  function persistSavedMap(mapObj) {
    try {
      localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify(mapObj));
    } catch (_err) {
      // ignore
    }
  }

  const TV_SPECIAL_URLS = {
    "^TWII": "https://tw.tradingview.com/symbols/TWSE-TAIEX/",
    "^TWOII": "https://tw.tradingview.com/symbols/TPEX-TPEX/",
    "^GSPC": "https://tw.tradingview.com/symbols/SP-SPX/",
    "^IXIC": "https://tw.tradingview.com/symbols/NASDAQ-IXIC/",
    "^SOX": "https://tw.tradingview.com/symbols/NASDAQ-SOX/",
    "^DJI": "https://tw.tradingview.com/symbols/DJ-DJI/",
    "^TNX": "https://tw.tradingview.com/symbols/TVC-US10Y/",
    "^UST2Y": "https://tw.tradingview.com/symbols/TVC-US02Y/",
    "^TYX": "https://tw.tradingview.com/symbols/TVC-US30Y/",
    JP10Y: "https://tw.tradingview.com/symbols/TVC-JP10Y/",
    "DX-Y.NYB": "https://tw.tradingview.com/symbols/TVC-DXY/",
    "TWD=X": "https://tw.tradingview.com/symbols/FX_IDC-USDTWD/",
    "JPY=X": "https://tw.tradingview.com/symbols/FX-USDJPY/",
    "EURUSD=X": "https://tw.tradingview.com/symbols/FX-EURUSD/",
    "CL=F": "https://tw.tradingview.com/symbols/NYMEX-CL1!/",
    "BZ=F": "https://tw.tradingview.com/symbols/ICEEUR-BRN1!/",
    "NG=F": "https://tw.tradingview.com/symbols/NYMEX-NG1!/",
    "GC=F": "https://tw.tradingview.com/symbols/COMEX-GC1!/",
    "SI=F": "https://tw.tradingview.com/symbols/COMEX-SI1!/",
    "HG=F": "https://tw.tradingview.com/symbols/COMEX-HG1!/",
    "ZC=F": "https://tw.tradingview.com/symbols/CBOT-ZC1!/",
    "ZS=F": "https://tw.tradingview.com/symbols/CBOT-ZS1!/",
    "^VIX": "https://tw.tradingview.com/symbols/TVC-VIX/",
    "^MOVE": "https://tw.tradingview.com/symbols/TVC-MOVE/",
    "BTC-USD": "https://tw.tradingview.com/symbols/BITSTAMP-BTCUSD/",
    NDC: "https://index.ndc.gov.tw/n/zh_tw",
  };

  function getStoredMarketsCollapsed() {
    try {
      return localStorage.getItem(MARKETS_STORAGE_KEY) === "1";
    } catch (_err) {
      return false;
    }
  }

  function getStoredHideRead() {
    try {
      return localStorage.getItem(HIDE_READ_STORAGE_KEY) === "1";
    } catch (_err) {
      return false;
    }
  }

  function getDefaultFocusMarket() {
    const twHour = (new Date().getUTCHours() + 8) % 24;
    return twHour >= 8 && twHour < 20 ? "evening" : "morning";
  }

  const state = {
    payload: null,
    editionMarketsCache: {},
    tab: "all",
    focusMarket: getDefaultFocusMarket(),
    marketScope: "all",
    heatmapSource: getDefaultFocusMarket() === "evening" ? "tw_stocks" : "AllUSA",
    heatmapPinned: false,
    heatmapCollapsed: false,
    query: "",
    targetStoryId: "",
    focusedTargetStoryId: "",
    staleTargetStoryId: "",
    esgPillar: "all",
    expandedIds: new Set(),
    expandedPerspectives: new Set(),
    archive: null,
    archiveIndex: null,
    archiveMonthCache: new Map(),
    archiveLoading: false,
    archiveShardLoading: false,
    archiveError: "",
    archiveMonth: "all",
    archiveSection: "all",
    archiveExpandAll: false,
    marketsCollapsed: getStoredMarketsCollapsed(),
    hideRead: getStoredHideRead(),
    savedOnly: false,
    savedVersion: 0,
    readUrls: loadReadSet(),
    savedStories: loadSavedMap(),
    kbdStoryIndex: -1,
    lastCheckedAt: Date.now(),
    lastQuoteSyncAt: null,
    quoteSyncInFlight: false,
    cloudRefreshPolling: false,
  };

  const renderCache = {
    colophonKey: "",
    yutinghaoKey: "",
    frontTickerKey: "",
    execBriefingKey: "",
    marketsKey: "",
    frontStoriesKey: "",
    pureGridKey: "",
    archiveKey: "",
  };

  const archiveMonthInFlight = new Map();
  let exportInFlight = false;
  let toastHideTimer = null;
  let activeToastAction = null;
  let newsFetchController = null;
  let archiveFetchController = null;
  let archiveFetchPromise = null;
  let pollTimeoutId = null;
  let lastFocusedBeforeModal = null;
  let scheduleScrollUiSync = () => {};

  function getClockInTz(tz) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).formatToParts(new Date());
      const map = {};
      for (const p of parts) map[p.type] = p.value;
      const wd = map.weekday || "";
      const hh = Number(map.hour || 0) % 24;
      const mm = Number(map.minute || 0);
      return { isWeekend: wd === "Sat" || wd === "Sun", mins: hh * 60 + mm };
    } catch (_err) {
      return { isWeekend: true, mins: 0 };
    }
  }

  function renderMarketSessionPills() {
    const el = document.getElementById("market-session-pills");
    if (!el) return;
    const tw = getClockInTz("Asia/Taipei");
    const us = getClockInTz("America/New_York");

    let twStatus = "休市";
    let twState = "closed";
    if (!tw.isWeekend) {
      if (tw.mins >= 9 * 60 && tw.mins <= 13 * 60 + 30) {
        twStatus = "盤中";
        twState = "open";
      } else if (tw.mins > 13 * 60 + 30 && tw.mins <= 14 * 60 + 30) {
        twStatus = "盤後";
        twState = "extended";
      }
    }

    let usStatus = "休市";
    let usState = "closed";
    if (!us.isWeekend) {
      if (us.mins >= 9 * 60 + 30 && us.mins < 16 * 60) {
        usStatus = "開盤";
        usState = "open";
      } else if (us.mins >= 4 * 60 && us.mins < 9 * 60 + 30) {
        usStatus = "盤前";
        usState = "extended";
      } else if (us.mins >= 16 * 60 && us.mins < 20 * 60) {
        usStatus = "盤後";
        usState = "extended";
      }
    }

    el.innerHTML =
      `<span class="session-pill" data-live="${twState}" title="台灣證交所正常交易時段 09:00–13:30 (台北時間)"><span class="session-pill__dot" aria-hidden="true"></span>台股 ${twStatus}</span>` +
      `<span class="session-pill" data-live="${usState}" title="美股正規交易時段 09:30–16:00 (美東時間)"><span class="session-pill__dot" aria-hidden="true"></span>美股 ${usStatus}</span>`;
  }

  function setRegionVisible(el, visible) {
    if (!el) return;
    el.hidden = !visible;
    el.setAttribute("aria-hidden", visible ? "false" : "true");
  }

  function isMobilePerspectiveViewport() {
    return Boolean(window.matchMedia && window.matchMedia("(max-width: 64rem)").matches);
  }

  function syncDrawerAccessibility(drawerEl, isOpen) {
    if (!drawerEl) return;
    drawerEl.setAttribute("data-open", isOpen ? "true" : "false");
    drawerEl.setAttribute("aria-hidden", isOpen ? "false" : "true");
    if (isOpen) {
      drawerEl.inert = false;
      drawerEl.removeAttribute("inert");
    } else {
      drawerEl.inert = true;
      drawerEl.setAttribute("inert", "");
    }
  }

  function syncPerspectiveBodyAccessibility(bodyEl, isOpen) {
    if (!bodyEl) return;
    if (isMobilePerspectiveViewport()) {
      syncDrawerAccessibility(bodyEl, isOpen);
    } else {
      bodyEl.setAttribute("data-open", isOpen ? "true" : "false");
      bodyEl.setAttribute("aria-hidden", "false");
      bodyEl.inert = false;
      bodyEl.removeAttribute("inert");
    }
  }

  function syncCardDrawerState(card, sid, isOpen) {
    if (!card) return;
    const drawer = card.querySelector(".factcheck-drawer");
    const fcBtn = card.querySelector("button.factcheck-toggle");
    const scoreBtn = card.querySelector(".story-meta__score[data-toggle-story]");
    const fcLbl = fcBtn?.querySelector("[data-toggle-label]");
    const drawerId = drawer?.id || fcBtn?.getAttribute("aria-controls") || "";
    if (drawer) syncDrawerAccessibility(drawer, isOpen);
    if (fcBtn) fcBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
    if (scoreBtn) {
      scoreBtn.setAttribute("role", "button");
      scoreBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
      if (drawerId) scoreBtn.setAttribute("aria-controls", drawerId);
    }
    if (fcLbl) fcLbl.textContent = isOpen ? "收合" : "展開";
  }

  function ensureToastRegion() {
    let el = document.getElementById("toast-region");
    if (!el && document.body) {
      el = document.createElement("div");
      el.id = "toast-region";
      el.className = "toast-region";
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      setRegionVisible(el, false);
      document.body.appendChild(el);
    }
    return el;
  }

  function hideToast() {
    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }
    activeToastAction = null;
    const el = document.getElementById("toast-region");
    if (el) setRegionVisible(el, false);
  }

  function showToast(message, { actionLabel = "", onAction = null, autoHideMs = 4000 } = {}) {
    const el = ensureToastRegion();
    if (!el) return;
    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }
    activeToastAction = typeof onAction === "function" ? onAction : null;
    el.innerHTML =
      `<span class="toast-region__msg">${escapeHtml(message)}</span>` +
      (actionLabel && activeToastAction
        ? `<button type="button" class="toast-region__action" data-toast-action>${escapeHtml(actionLabel)}</button>`
        : "") +
      `<button type="button" class="toast-region__close" data-toast-close aria-label="關閉提示">✕</button>`;
    setRegionVisible(el, true);
    if (autoHideMs > 0) {
      toastHideTimer = setTimeout(() => {
        hideToast();
      }, autoHideMs);
    }
  }

  function syncHorizontalScrollCue(el) {
    if (!el) return;
    const sw = Number(el.scrollWidth || 0);
    const cw = Number(el.clientWidth || 0);
    const sl = Number(el.scrollLeft || 0);
    const hasMore = sw > cw + 4 && sl + cw < sw - 4;
    el.setAttribute("data-scroll-more", hasMore ? "true" : "false");
  }

  function ensureHideReadButton() {
    let btn = document.getElementById("hide-read-btn");
    if (!btn) {
      const utility = document.querySelector(".utility-actions");
      if (utility) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.id = "hide-read-btn";
        btn.className = "utility-btn";
        btn.setAttribute("data-toggle-hide-read", "");
        btn.setAttribute("aria-pressed", "false");
        btn.setAttribute("title", "隱藏已閱讀過的報導 ( h )");
        btn.textContent = "隱藏已讀";
        const savedBtn = document.getElementById("saved-filter-btn");
        if (savedBtn && savedBtn.parentNode === utility) {
          utility.insertBefore(btn, savedBtn);
        } else {
          utility.appendChild(btn);
        }
      }
    }
    return btn;
  }

  function updateHideReadButton() {
    const btn = ensureHideReadButton();
    if (!btn) return;
    btn.setAttribute("aria-pressed", state.hideRead ? "true" : "false");
    btn.textContent = "隱藏已讀";
    btn.setAttribute("aria-label", state.hideRead ? "已啟用隱藏已讀報導，點擊顯示全部" : "隱藏已讀報導");
  }

  function toggleHideRead() {
    state.hideRead = !state.hideRead;
    try {
      localStorage.setItem(HIDE_READ_STORAGE_KEY, state.hideRead ? "1" : "0");
    } catch (_err) {
      // ignore
    }
    updateHideReadButton();
    renderCache.frontStoriesKey = "";
    renderCache.pureGridKey = "";
    renderCache.archiveKey = "";
    if (state.tab === "archive" && !state.savedOnly) renderArchive();
    else renderAll();
  }

  function updateSavedFilterButton() {
    const btn = document.getElementById("saved-filter-btn");
    if (!btn) return;
    const count = Object.keys(state.savedStories).length;
    btn.setAttribute("aria-pressed", state.savedOnly ? "true" : "false");
    btn.textContent = count > 0 ? "★ 收藏" : "☆ 收藏";
    btn.setAttribute("aria-label", count > 0 ? `僅檢視已收藏的報導（目前 ${count} 篇）` : "僅檢視已收藏的報導");
    btn.setAttribute("title", count > 0 ? `查看我的收藏（目前 ${count} 篇）` : "查看我的收藏");
  }

  function isStorySaved(url, id) {
    const k = url || id;
    return Boolean(k && state.savedStories[k]);
  }

  function isStoryRead(url, id) {
    return Boolean((url && state.readUrls.has(url)) || (id && state.readUrls.has(id)));
  }

  function markStoryReadByIdOrUrl(url, id) {
    const k = url || id;
    if (!k) return;
    state.readUrls.add(k);
    persistReadSet(state.readUrls);
    const selectors = [`[data-story-url="${CSS.escape(k)}"]`, `li[data-archive-url="${CSS.escape(k)}"]`];
    if (id) selectors.push(`[data-story-id="${CSS.escape(id)}"]`);
    document.querySelectorAll(selectors.join(", ")).forEach((el) => {
      el.classList.add("is-read");
    });
    if (state.hideRead) {
      renderCache.frontStoriesKey = "";
      renderCache.pureGridKey = "";
      renderCache.archiveKey = "";
    }
  }

  function applySavedAndReadClassesToDom() {
    document.querySelectorAll("article[data-story-id], li[data-archive-url]").forEach((el) => {
      const url = el.getAttribute("data-story-url") || el.getAttribute("data-archive-url") || "";
      const sid = el.getAttribute("data-story-id") || "";
      el.classList.toggle("is-read", isStoryRead(url, sid));
      const bbtn = el.querySelector("[data-bookmark-story], [data-bookmark-archive]");
      if (bbtn) {
        const saved = isStorySaved(url, sid);
        bbtn.setAttribute("aria-pressed", saved ? "true" : "false");
        bbtn.textContent = saved ? "★" : "☆";
        bbtn.setAttribute("title", saved ? "取消收藏" : "收藏此篇報導");
      }
      if (sid && el.tagName === "ARTICLE") {
        const isDrawerOpen = state.expandedIds.has(sid);
        syncCardDrawerState(el, sid, isDrawerOpen);

        const isPerspOpen = state.expandedPerspectives.has(sid);
        const pBody = el.querySelector(".perspective-panel__body");
        const pBtn = el.querySelector("[data-toggle-perspective]");
        const pLbl = pBtn?.querySelector("[data-toggle-label]");
        if (pBody) syncPerspectiveBodyAccessibility(pBody, isPerspOpen);
        if (pBtn) pBtn.setAttribute("aria-expanded", isPerspOpen ? "true" : "false");
        if (pLbl) pLbl.textContent = isPerspOpen ? "收合" : "展開";
      }
    });
    updateSavedFilterButton();
    updateHideReadButton();
  }

  function getStoredTheme() {
    try {
      const val = localStorage.getItem(THEME_STORAGE_KEY);
      return val === "dark" || val === "light" ? val : null;
    } catch (_err) {
      return null;
    }
  }

  function getEffectiveTheme() {
    const stored = getStoredTheme();
    if (stored) return stored;
    const attr = document.documentElement.getAttribute("data-theme");
    if (attr === "dark" || attr === "light") return attr;
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      return "dark";
    }
    return "light";
  }

  function applyTheme(theme, persist) {
    const mode = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", mode);
    const metaTheme = document.getElementById("meta-theme-color");
    if (metaTheme) {
      metaTheme.setAttribute("content", mode === "dark" ? "#0A0C10" : "#F8F6F1");
    }
    if (persist) {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, mode);
      } catch (_err) {
        // ignore storage errors
      }
    }
    const btn = document.getElementById("theme-toggle");
    if (btn) {
      const isDark = mode === "dark";
      btn.setAttribute("aria-pressed", isDark ? "true" : "false");
      btn.setAttribute("title", isDark ? "切換至淺色報紙主題" : "切換至深色報版主題");
      const icon = btn.querySelector("[data-theme-icon]");
      const label = btn.querySelector("[data-theme-label]");
      if (icon) icon.textContent = isDark ? "☀" : "☾";
      if (label) label.textContent = isDark ? "淺色" : "深色";
    }
    syncTradingViewHeatmapTheme(mode);
  }

  function formatCompactUpdated(dateStr, updatedAt) {
    const u = String(updatedAt || "").trim();
    if (!u) return "";
    if (dateStr && u.startsWith(`${dateStr} `)) {
      return `${u.slice(dateStr.length + 1)} 更新`;
    }
    const m = u.match(/^\d{4}-(\d{2}-\d{2}\s+\d{2}:\d{2})/);
    if (m) return `${m[1]} 更新`;
    return `${u} 更新`;
  }

  function formatRelativeAge(isoStr) {
    if (!isoStr) return "";
    try {
      const ts = new Date(isoStr).getTime();
      if (Number.isNaN(ts)) return "";
      const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
      if (diffMin < 2) return "剛剛";
      if (diffMin < 60) return `${diffMin} 分前`;
      const hrs = Math.floor(diffMin / 60);
      if (hrs < 24) return `${hrs} 小時前`;
      return `${Math.floor(hrs / 24)} 天前`;
    } catch (_err) {
      return "";
    }
  }

  function updateFreshnessLabel() {
    const el = document.getElementById("masthead-freshness");
    if (!el || !state.payload) return;
    const rel = formatRelativeAge(state.payload.generatedAt);
    el.textContent = rel ? `· ${rel}` : "";
  }

  function escapeHtml(raw) {
    return String(raw ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatTime(isoStr) {
    if (!isoStr) return "今日更新";
    try {
      const d = new Date(isoStr);
      if (Number.isNaN(d.getTime())) return String(isoStr);
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      const dd = String(d.getDate()).padStart(2, "0");
      const hh = String(d.getHours()).padStart(2, "0");
      const min = String(d.getMinutes()).padStart(2, "0");
      const ageH = (Date.now() - d.getTime()) / 3600000;
      const base = `${mm}/${dd} ${hh}:${min}`;
      return ageH >= 24 ? `${base} · ${Math.floor(ageH / 24)} 天前` : base;
    } catch (_err) {
      return String(isoStr);
    }
  }

  function formatNumber(val, digits) {
    const num = Number(val);
    if (!Number.isFinite(num)) return String(val ?? "—");
    const d = typeof digits === "number" ? digits : 2;
    if (d === 0) {
      const hasFrac = Math.abs(num - Math.round(num)) > 1e-4;
      if (hasFrac) {
        return Math.abs(num) >= 10000
          ? num.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })
          : num.toFixed(1);
      }
      return Math.abs(num) >= 10000
        ? Math.round(num).toLocaleString("en-US")
        : Math.round(num).toString();
    }
    return num.toFixed(d);
  }

  function resolveChartStroke(trendOrUp, market) {
    const trend =
      trendOrUp === "flat" || trendOrUp === 0
        ? "flat"
        : trendOrUp === "up" || trendOrUp === true || (typeof trendOrUp === "number" && trendOrUp > 0)
        ? "up"
        : "down";
    if (trend === "flat") return "var(--color-muted)";
    if (market === "tw") {
      return trend === "up" ? "var(--color-error)" : "var(--color-accent)";
    }
    return trend === "up" ? "var(--color-accent)" : "var(--color-error)";
  }

  function buildSparklineSvg(history, label, trend, market) {
    const pts = Array.isArray(history)
      ? history.map(Number).filter((n) => Number.isFinite(n))
      : [];
    if (pts.length < 2) return "";
    const w = 56;
    const h = 20;
    const pad = 2.0;
    const min = Math.min(...pts);
    const max = Math.max(...pts);
    const span = max - min || 1;
    const coords = pts.map((v, i) => {
      const x = pad + (i / (pts.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - min) / span) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const last = coords[coords.length - 1].split(",");
    const strokeVar = resolveChartStroke(trend, market);
    return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeHtml(label)} 近期走勢">
      <title>${escapeHtml(label)} 近期走勢（最低 ${min}，最高 ${max}）</title>
      <polyline fill="none" stroke="${strokeVar}" stroke-width="1.5" points="${coords.join(" ")}" />
      <circle cx="${last[0]}" cy="${last[1]}" r="2.0" fill="${strokeVar}" />
    </svg>`;
  }

  function renderMarketCell(item, cellClass) {
    const digits = typeof item.digits === "number" ? item.digits : 2;
    const valStr = formatNumber(item.value, digits);
    const chg = Number(item.change || 0);
    const pct = Number(item.changePct || 0);
    const sign = chg > 0 ? "+" : "";
    const trend = chg > 0 ? "up" : chg < 0 ? "down" : "flat";
    const marketAttr = item.market ? ` data-market="${escapeHtml(item.market)}"` : "";
    const symbolHtml =
      item.symbol && item.symbol !== "NDC"
        ? `<code class="market-cell__symbol">${escapeHtml(item.symbol)}</code>`
        : "";
    const deltaText = item.light
      ? `${item.light}（${sign}${formatNumber(chg, digits)} ${item.unit || ""}）`
      : `${sign}${formatNumber(chg, digits)} (${sign}${pct.toFixed(2)}%)`;
    const spark = buildSparklineSvg(item.history, item.label, trend, item.market);
    const href = buildTradingViewSymbolUrl(item);
    const titleHint =
      item.symbol === "NDC"
        ? `${item.label}（點擊檢視走勢與指標詳情）`
        : `${item.label}（點擊檢視站內走勢圖，Cmd/Ctrl+點擊直開 TradingView）`;
    return `<a class="${escapeHtml(cellClass)}"${marketAttr} data-quote-id="${escapeHtml(item.id || "")}" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(titleHint)}">
      <div class="macro-cell__main">
        <div class="macro-cell__title-row">
          <p class="market-cell__name">${escapeHtml(item.label)}</p>
          ${symbolHtml}
          <span class="market-cell__ext" aria-hidden="true">↗</span>
        </div>
        <div class="macro-cell__value-row">
          <span class="macro-cell__value">${escapeHtml(valStr)}</span>
          ${item.unit ? `<span class="macro-cell__unit">${escapeHtml(item.unit)}</span>` : ""}
        </div>
        <div class="${escapeHtml(cellClass)}__delta" data-trend="${trend}">${escapeHtml(deltaText)}</div>
      </div>
      <div class="macro-cell__spark">
        ${spark}
        <span class="macro-cell__asof">${escapeHtml(item.asOf || "")}</span>
      </div>
    </a>`;
  }

  function normalizeEditionGroup(rawGroup) {
    if (!rawGroup || !Array.isArray(rawGroup.items)) return null;
    if (Array.isArray(rawGroup.categories) && rawGroup.categories.length) {
      return rawGroup;
    }
    const catMap = new Map();
    for (const it of rawGroup.items) {
      const ck = it.category || it.group || "other";
      if (!catMap.has(ck)) {
        catMap.set(ck, { key: ck, label: it.categoryLabel || ck, items: [] });
      }
      catMap.get(ck).items.push(it);
    }
    return {
      ...rawGroup,
      indices: rawGroup.items.filter((x) => x.group === "index"),
      stocks: rawGroup.items.filter((x) => x.group !== "index"),
      categories: Array.from(catMap.values()),
    };
  }

  function getAllMarketItems(payload) {
    const out = [];
    const seen = new Set();
    const pushList = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const it of arr) {
        if (!it || typeof it !== "object") continue;
        const k = it.id || it.symbol;
        if (k && seen.has(k)) continue;
        if (k) seen.add(k);
        out.push(it);
      }
    };
    const edMap = payload?.edition_markets || payload?.macro?.edition_markets || state.editionMarketsCache || {};
    pushList(edMap.evening?.items);
    pushList(edMap.morning?.items);
    pushList(payload?.macro_indicators || payload?.macro?.macro_indicators || payload?.macro?.items);
    return out;
  }

  function renderTickerChip(item) {
    const digits = typeof item.digits === "number" ? item.digits : 2;
    const valStr = formatNumber(item.value, digits);
    const chg = Number(item.change || 0);
    const pct = Number(item.changePct || 0);
    const sign = chg > 0 ? "+" : "";
    const trend = chg > 0 ? "up" : chg < 0 ? "down" : "flat";
    const unit = item.unit || "";
    const deltaText = item.light ? String(item.light).split("（")[0] : `${sign}${pct.toFixed(2)}%`;
    const shortLabel = String(item.label || "")
      .replace(/期貨|殖利率| \(DXY\)|恐慌指數|紐約/g, "")
      .trim();
    const href = buildTradingViewSymbolUrl(item);
    return `<a class="ticker-chip" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" data-market="${escapeHtml(item.market || "us")}" data-quote-id="${escapeHtml(item.id || "")}" title="${escapeHtml(item.label)}（點擊檢視走勢圖）">
      <span class="ticker-chip__name">${escapeHtml(shortLabel)}</span>
      <span class="ticker-chip__val">${escapeHtml(valStr)}${unit === "%" ? "%" : ""}</span>
      <span class="ticker-chip__delta" data-trend="${trend}">${escapeHtml(deltaText)}</span>
    </a>`;
  }

  function renderFrontTicker(payload, marketKey) {
    const section = document.getElementById("front-ticker-section");
    const rail = document.getElementById("front-ticker-rail");
    if (!section || !rail || !payload) return;

    const edMap = payload.edition_markets || payload.macro?.edition_markets || state.editionMarketsCache || {};
    if (edMap && (edMap.morning || edMap.evening)) {
      state.editionMarketsCache = { ...state.editionMarketsCache, ...edMap };
    }

    const key = marketKey === "evening" ? "evening" : "morning";
    const isTw = key === "evening";
    section.setAttribute("data-market-convention", isTw ? "tw" : "us");
    document.querySelectorAll("[data-focus-market]").forEach((btn) => {
      const mk = btn.getAttribute("data-focus-market");
      btn.setAttribute("aria-pressed", mk === key ? "true" : "false");
    });

    const tickerKey = `${payload.generatedAt || ""}|${key}|${state.lastQuoteSyncAt?.getTime() || 0}`;
    if (state.marketsCollapsed) {
      setRegionVisible(section, false);
      return;
    }
    if (renderCache.frontTickerKey === tickerKey && rail.childElementCount > 0) {
      setRegionVisible(section, true);
      syncHorizontalScrollCue(rail);
      return;
    }

    const byId = new Map();
    for (const it of getAllMarketItems(payload)) {
      if (it.id) byId.set(it.id, it);
    }

    const ids = isTw
      ? ["twii", "twoii", "2330", "0050", "sp500", "us10y", "dxy", "gold"]
      : ["sp500", "nasdaq", "sox", "nvda", "tsm", "us10y", "dxy", "gold"];
    const picked = ids.map((id) => byId.get(id)).filter(Boolean);
    if (!picked.length) {
      setRegionVisible(section, false);
      return;
    }
    const statusBadge = document.getElementById("front-ticker-status");
    if (statusBadge) {
      const twClock = getClockInTz("Asia/Taipei");
      const usClock = getClockInTz("America/New_York");
      const twOpen = !twClock.isWeekend && twClock.mins >= 9 * 60 && twClock.mins <= 13 * 60 + 30;
      const usOpen = !usClock.isWeekend && usClock.mins >= 9 * 60 + 30 && usClock.mins < 16 * 60;
      const activeItems = picked.filter((x) => (isTw ? x.market === "tw" : x.market === "us"));
      const asOfPool = activeItems.length ? activeItems : picked;
      const latestAsOf =
        asOfPool
          .map((x) => String(x.asOf || ""))
          .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s))
          .sort()
          .pop() || "";
      const activeClosed = isTw ? !twOpen : !usOpen;
      const isTwPreOpen = isTw && !twClock.isWeekend && twClock.mins < 9 * 60;
      if (isTwPreOpen) {
        statusBadge.textContent = "開盤前・前日收盤";
        setRegionVisible(statusBadge, true);
        statusBadge.setAttribute("data-closed", "preopen");
      } else if (activeClosed) {
        const md = latestAsOf ? `${latestAsOf.slice(5, 7)}/${latestAsOf.slice(8, 10)}` : "";
        statusBadge.textContent = md ? `休市中・資料截至 ${md} 收盤` : "休市中";
        setRegionVisible(statusBadge, true);
        statusBadge.setAttribute("data-closed", "true");
      } else {
        statusBadge.textContent = "";
        setRegionVisible(statusBadge, false);
        statusBadge.removeAttribute("data-closed");
      }
    }
    setRegionVisible(section, true);
    rail.innerHTML = picked.map((it) => renderTickerChip(it)).join("");
    renderCache.frontTickerKey = tickerKey;
    syncHorizontalScrollCue(rail);
  }

  function renderSearchMarketMatches(payload, newsCount) {
    const box = document.getElementById("search-market-matches");
    if (!box) return 0;
    const q = state.query.trim();
    if (!q || state.tab !== "all") {
      setRegionVisible(box, false);
      box.innerHTML = "";
      return 0;
    }
    const hits = filterMarketItems(getAllMarketItems(payload));
    if (!hits.length) {
      setRegionVisible(box, false);
      box.innerHTML = "";
      return 0;
    }
    const shown = hits.slice(0, 8);
    const cols = shown.length <= 2 ? "2" : shown.length === 3 ? "3" : "4";
    const subNote =
      newsCount === 0
        ? `<p class="macro-section__note">今日新聞無相符報導，以下為符合檢索之即時市場報價（點擊開啟走勢圖）</p>`
        : "";
    setRegionVisible(box, true);
    box.innerHTML = `<div class="search-market-matches__head">
      <h2>相符市場報價</h2>
      <button type="button" class="ticker-more-btn" data-open-markets-tab>前往市場數據查看熱圖 →</button>
    </div>
    ${subNote}
    <div class="market-grid" data-cols="${cols}">
      ${shown.map((it) => renderMarketCell(it, "market-cell")).join("")}
    </div>`;
    return hits.length;
  }

  function renderYutinghaoBriefing(payload) {
    const sec = document.getElementById("yutinghao-section");
    const brief = payload?.yutinghaoBriefing;
    if (!sec || !brief || !brief.latest) return;

    const latest = brief.latest;
    const ytKey = `${latest.videoId || ""}|${latest.title || ""}|${latest.publishedAt || ""}`;
    if (renderCache.yutinghaoKey === ytKey && sec.childElementCount > 0) {
      return;
    }
    renderCache.yutinghaoKey = ytKey;
    const chUrl = brief.channelUrl || "https://www.youtube.com/@yutinghaofinance";
    const liveUrl = brief.liveStreamUrl || `${chUrl}/streams`;
    const podUrl =
      brief.podcastUrl ||
      "https://podcasts.apple.com/tw/podcast/%E6%B8%B8%E5%BA%AD%E7%9A%93%E7%9A%84%E8%B2%A1%E7%B6%93%E7%9A%93%E8%A7%92/id1488295306";
    const outlineHtml = latest.outlineIntro
      ? `<p class="yutinghao-outline">${escapeHtml(latest.outlineIntro)}</p>`
      : "";
    const ptsHtml = (latest.summaryPoints || [])
      .map((p) => `<li>${escapeHtml(p)}</li>`)
      .join("");
    const chapHtml = (latest.chapters || [])
      .map(
        (c) =>
          `<li><a href="${escapeHtml(c.url)}" target="_blank" rel="noopener noreferrer"><code class="yutinghao-time">${escapeHtml(c.time)}</code><span>${escapeHtml(c.label)}</span></a></li>`
      )
      .join("");
    const recHtml = (brief.recent || [])
      .slice(0, 3)
      .map(
        (ep) =>
          `<li><a href="${escapeHtml(ep.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ep.title)}</a><span class="yutinghao-recent__date">${escapeHtml(ep.publishedAt || "")}</span></li>`
      )
      .join("");

    const vid = String(latest.videoId || "").trim();
    const litePlayerHtml = vid
      ? `<div class="yt-lite-player" data-yt-embed="${escapeHtml(vid)}">
          <button type="button" class="yt-lite-player__btn" data-yt-play="${escapeHtml(vid)}" aria-label="站內播放游庭皓本集影片：${escapeHtml(latest.title)}">
            <img src="https://i.ytimg.com/vi/${escapeHtml(vid)}/hqdefault.jpg" alt="${escapeHtml(latest.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
            <span class="yt-lite-player__badge"><span aria-hidden="true">▶</span> 站內即時播放</span>
          </button>
        </div>`
      : "";

    sec.innerHTML = `<div class="macro-section__head">
      <h2 id="yutinghao-heading">游庭皓的財經皓角｜早晨財經速解讀</h2>
      <p class="macro-section__note">${escapeHtml(brief.programName || "平日 08:30 至 09:00 直播")}</p>
    </div>
    <div class="yutinghao-grid">
      <article class="yutinghao-lead">
        ${litePlayerHtml}
        <h3><a href="${escapeHtml(latest.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(latest.title)}</a></h3>
        <p class="yutinghao-meta">發布：${escapeHtml(latest.publishedAt || "")} ｜ ${escapeHtml(brief.channelName || "游庭皓的財經皓角")}</p>
        ${outlineHtml}
        <div class="yutinghao-actions">
          <a class="yutinghao-btn" href="${escapeHtml(latest.url)}" target="_blank" rel="noopener noreferrer">觀看本集回放</a>
          <a class="yutinghao-btn yutinghao-btn--secondary" href="${escapeHtml(liveUrl)}" target="_blank" rel="noopener noreferrer">前往頻道直播間</a>
          <a class="yutinghao-btn yutinghao-btn--secondary" href="${escapeHtml(podUrl)}" target="_blank" rel="noopener noreferrer">收聽 Podcast</a>
        </div>
      </article>
      <aside class="yutinghao-chapters" aria-label="財經皓角重點摘要、時間軸與近期節目">
        ${
          ptsHtml
            ? `<details class="inline-disclosure">
                <summary><span>本集重點摘要</span><span class="inline-disclosure__hint"></span></summary>
                <div class="inline-disclosure__body"><ul class="yutinghao-summary">${ptsHtml}</ul></div>
              </details>`
            : ""
        }
        ${
          chapHtml
            ? `<details class="inline-disclosure">
                <summary><span>時間軸重點跳轉</span><span class="inline-disclosure__hint"></span></summary>
                <div class="inline-disclosure__body"><ul class="yutinghao-chapter-list">${chapHtml}</ul></div>
              </details>`
            : ""
        }
        ${
          recHtml
            ? `<details class="inline-disclosure">
                <summary><span>近期節目存檔</span><span class="inline-disclosure__hint"></span></summary>
                <div class="inline-disclosure__body"><ul class="yutinghao-recent-list">${recHtml}</ul></div>
              </details>`
            : ""
        }
      </aside>
    </div>`;
  }

  function renderFactLedgerFigure(story) {
    const facts = Array.isArray(story.core_facts) ? story.core_facts : [];
    const cells = facts.slice(0, 3).map((f, idx) => {
      const metric = f.metric ? f.metric : `核心事實 0${idx + 1}`;
      const confirmed = Array.isArray(f.confirmed_by) ? f.confirmed_by.join("、") : story.source;
      return `<div class="fact-ledger-figure__cell">
        <dt>交叉核實：${escapeHtml(confirmed)}</dt>
        <dd>${escapeHtml(metric)}</dd>
      </div>`;
    });
    return `<div class="fact-ledger-figure" role="group" aria-label="核心數據摘要">
      <p class="fact-ledger-figure__title">核心數據摘要</p>
      <dl class="fact-ledger-figure__grid">${cells.join("")}</dl>
    </div>`;
  }

  function formatStoryCitation(item, fallbackDate) {
    if (!item || typeof item !== "object") return "";
    const source = String(item.source || "Kyle's News").trim();
    const dateStr = String(item.date || item.publishedAt || fallbackDate || "").slice(0, 10) || "n.d.";
    const rawTitle = String(item.title || "").trim().replace(/\s+/g, " ");
    const titleEnd = /[.。!?！？]$/.test(rawTitle) ? rawTitle : `${rawTitle}.`;
    const rawMetrics = Array.isArray(item.metrics)
      ? item.metrics
      : Array.isArray(item.core_facts)
      ? item.core_facts.map((f) => f?.metric)
      : [];
    const uniqueMetrics = Array.from(
      new Set(rawMetrics.map((m) => String(m || "").trim()).filter(Boolean))
    ).slice(0, 3);
    const metricsSegment = uniqueMetrics.length ? ` [${uniqueMetrics.join("；")}].` : "";
    const url = String(item.url || "").trim();
    return `${source} (${dateStr}). ${titleEnd}${metricsSegment}${url ? ` ${url}` : ""}`.trim();
  }

  async function copyTextToClipboard(text) {
    const val = String(text || "");
    if (!val) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(val);
        return true;
      }
    } catch (_err) {
      // fall back to execCommand
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = val;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      if (typeof ta.select === "function") ta.select();
      const ok = typeof document.execCommand === "function" ? document.execCommand("copy") : false;
      ta.remove();
      return Boolean(ok);
    } catch (_err) {
      return false;
    }
  }

  function renderLeadMedia(story, idx = 0) {
    if (!story.imageUrl) {
      return renderFactLedgerFigure(story);
    }
    const credit = story.imageCredit || story.source || "原始媒體";
    const imgPriority =
      idx === 0
        ? 'loading="eager" fetchpriority="high" decoding="async"'
        : 'loading="lazy" decoding="async"';
    return `<figure class="lead-story__media">
      <img src="${escapeHtml(story.imageUrl)}" alt="${escapeHtml(story.title)}" ${imgPriority} referrerpolicy="no-referrer" data-fallback-story="${escapeHtml(story.id)}" />
      <figcaption>圖／${escapeHtml(credit)}</figcaption>
    </figure>`;
  }

  function renderFactcheckDrawer(story, isOpen, idScope = "front") {
    const sb = story.scoreBreakdown || {};
    const facts = Array.isArray(story.core_facts) ? story.core_facts : [];
    const isOpinion = story.articleType === "opinion";
    const factsHeading = isOpinion ? "核心論點與倡議" : "核心核實事實";
    const perspectives = Array.isArray(story.media_perspectives) ? story.media_perspectives : [];
    const sources = Array.isArray(story.sources) ? story.sources : [];
    const drawerId = `drawer-${idScope}-${story.id}`;

    return `<div class="factcheck-disclosure">
      <button type="button" class="factcheck-toggle" data-toggle-story="${escapeHtml(story.id)}" aria-expanded="${isOpen ? "true" : "false"}" aria-controls="${escapeHtml(drawerId)}">
        <span>檢視${isOpinion ? "論點來源" : "事實查核"}與原始出處</span>
        <span data-toggle-label>${isOpen ? "收合" : "展開"}</span>
      </button>
      <div id="${escapeHtml(drawerId)}" class="factcheck-drawer" data-open="${isOpen ? "true" : "false"}" aria-hidden="${isOpen ? "false" : "true"}"${isOpen ? "" : " inert"}>
        <div class="factcheck-drawer__inner">
          <div class="factcheck-drawer__content">
            <dl class="score-breakdown" aria-label="四維度評分拆解">
              <div>
                <dt>跨媒體共鳴 (35%)</dt>
                <dd>${escapeHtml(sb.resonance ?? 0)} / 35</dd>
              </div>
              <div>
                <dt>實質結構影響 (35%)</dt>
                <dd>${escapeHtml(sb.impact ?? 0)} / 35</dd>
              </div>
              <div>
                <dt>數據事實密度 (20%)</dt>
                <dd>${escapeHtml(sb.data ?? 0)} / 20</dd>
              </div>
              <div>
                <dt>時效持久度 (10%)</dt>
                <dd>${escapeHtml(sb.durability ?? 0)} / 10</dd>
              </div>
            </dl>
            ${
              facts.length
                ? `<div class="core-facts-box">
                    <h4>${factsHeading}</h4>
                    <ul class="core-facts-list">
                      ${facts
                        .map(
                          (f) => `<li>
                            ${escapeHtml(f.text)}
                            <span class="core-facts-list__sources">［${escapeHtml((f.confirmed_by || []).join("、"))}］</span>
                          </li>`
                        )
                        .join("")}
                    </ul>
                  </div>`
                : ""
            }
            ${
              perspectives.length
                ? `<div class="source-links-block">
                    <h5>媒體視角對照</h5>
                    <ul class="perspective-list">
                      ${perspectives
                        .map(
                          (p) => `<li class="perspective-item">
                            <div class="perspective-item__header">
                              <span class="perspective-item__media">${escapeHtml(p.media)}</span>
                              <span class="perspective-item__angle">${escapeHtml(p.angle)}</span>
                            </div>
                            <p class="perspective-item__headline">
                              <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.headline)}</a>
                            </p>
                            <p class="perspective-item__focus">${escapeHtml(p.focus || p.excerpt || "")}</p>
                          </li>`
                        )
                        .join("")}
                    </ul>
                  </div>`
                : ""
            }
            ${
              story.unverified_notice
                ? `<div class="unverified-callout unverified-callout--warn" role="note">
                    <strong>單一消息源提示：</strong>${escapeHtml(story.unverified_notice)}
                  </div>`
                : ""
            }
            <div class="source-links-block">
              <h5>原始報導連結</h5>
              <ul class="source-links-list">
                ${sources
                  .map(
                    (s) => `<li>
                      <span><strong>${escapeHtml(s.media)}</strong>：${escapeHtml(s.headline)}</span>
                      <a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">閱讀原文</a>
                    </li>`
                  )
                  .join("")}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>`;
  }

  function inferEsgPillar(label) {
    const text = String(label || "").trim();
    if (!text) return "E";
    if (/^E\b/i.test(text)) return "E";
    if (/^S\b|勞權|勞工|人權|職場|社會|多元|DEI|社區|公正轉型|工安/i.test(text)) return "S";
    if (/^G\b|IFRS|TCFD|揭露|治理|董事|漂綠|永續金融|綠色債券|法規|合規|確信|評等/i.test(text)) return "G";
    return "E";
  }

  function renderEsgPillars(story) {
    if (!story) return "";
    const dims =
      Array.isArray(story.esgDimensions) && story.esgDimensions.length
        ? story.esgDimensions
        : story.section === "esg" && Array.isArray(story.impactCategories)
        ? story.impactCategories
        : [];
    const cleaned = dims.map((d) => String(d || "").trim()).filter(Boolean).slice(0, 3);
    if (!cleaned.length) return "";
    return `<ul class="esg-pillars" aria-label="ESG 永續構面">${cleaned
      .map(
        (tag) =>
          `<li class="esg-pillars__item"><button type="button" class="esg-pillar" data-pillar="${inferEsgPillar(tag)}" data-jump-esg-pillar="${escapeHtml(tag)}" title="點擊檢視「${escapeHtml(tag)}」構面報導">${escapeHtml(tag)}</button></li>`
      )
      .join("")}</ul>`;
  }

  function renderLeadStory(story, idx, idScope = "lead") {
    const facts = Array.isArray(story.core_facts) ? story.core_facts : [];
    const perspectives = Array.isArray(story.media_perspectives) ? story.media_perspectives : [];
    const isOpen = state.expandedIds.has(story.id);
    const isPerspOpen = state.expandedPerspectives.has(story.id);
    const isEsg = story.section === "esg";
    const sectionLabel = getSectionLabel(story.section);
    const perspBodyId = `persp-${idScope}-${story.id}`;

    const isOpinion = story.articleType === "opinion";
    const opinionBadge = isOpinion ? `<span class="story-meta__item story-meta__opinion">評論觀點</span>` : "";
    const factsDisclosureHtml = facts.length
      ? `<details class="inline-disclosure">
          <summary><span>${isOpinion ? "關鍵論點" : "關鍵事實"}</span><span class="inline-disclosure__hint"></span></summary>
          <div class="inline-disclosure__body">
            <div class="core-facts-box">
              <ul class="core-facts-list">
                ${facts
                  .map(
                    (f) => `<li>
                      ${escapeHtml(f.text)}
                      <span class="core-facts-list__sources">［${escapeHtml((f.confirmed_by || []).join("、"))}］</span>
                    </li>`
                  )
                  .join("")}
              </ul>
            </div>
          </div>
        </details>`
      : "";

    const hasMultiPersp = perspectives.length >= 2;
    const isSaved = isStorySaved(story.url, story.id);
    const isRead = isStoryRead(story.url, story.id);
    const sb = story.scoreBreakdown || {};
    const impTagsSource =
      Array.isArray(story.esgDimensions) && story.esgDimensions.length
        ? story.esgDimensions
        : story.impactCategories || [];
    const impTagsHtml = impTagsSource
      .slice(0, 4)
      .map((c) => `<span class="context-tag">${escapeHtml(c)}</span>`)
      .join("");
    const meterRows = [
      ["跨媒體共鳴", Number(sb.resonance || 0), 35],
      ["實質結構影響", Number(sb.impact || 0), 35],
      ["數據事實密度", Number(sb.data || 0), 20],
      ["時效持久度", Number(sb.durability || 0), 10],
    ];
    const metersHtml = meterRows
      .map(
        ([lbl, val, mx]) => `<div class="context-meter">
          <div class="context-meter__row"><span>${lbl}</span><code>${val}/${mx}</code></div>
          <div class="context-meter__track"><span style="inline-size:${Math.min(100, Math.round((val / mx) * 100))}%"></span></div>
        </div>`
      )
      .join("");
    const contextFactsHtml = facts.length
      ? `<ul class="context-facts">${facts
          .map(
            (f) => `<li>${escapeHtml(f.text)}<span class="core-facts-list__sources">［${escapeHtml((f.confirmed_by || []).join("、"))}］</span></li>`
          )
          .join("")}</ul>`
      : "";
    const asideTitle = hasMultiPersp ? "媒體視角對照" : "編輯脈絡與數據卡";
    const asideSub = hasMultiPersp
      ? "跨媒體報導角度對照"
      : `綜合評分 ${story.score} / 100 · 核心事實與影響維度`;
    const asideBodyHtml = hasMultiPersp
      ? `<ul class="perspective-list">
          ${perspectives
            .map(
              (p) => `<li class="perspective-item">
                <div class="perspective-item__header">
                  <span class="perspective-item__media">${escapeHtml(p.media)}</span>
                  <span class="perspective-item__angle">${escapeHtml(p.angle)}</span>
                </div>
                <p class="perspective-item__headline">
                  <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.headline)}</a>
                </p>
                <p class="perspective-item__focus">${escapeHtml(p.focus || p.excerpt || "")}</p>
              </li>`
            )
            .join("")}
        </ul>`
      : `<div class="context-panel">
          ${impTagsHtml ? `<div class="context-tags">${impTagsHtml}</div>` : ""}
          <div class="context-meters">${metersHtml}</div>
          ${contextFactsHtml}
        </div>`;

    const drawerId = `drawer-${idScope}-${story.id}`;
    const mobilePerspClosed = !isPerspOpen && isMobilePerspectiveViewport();

    return `<article class="lead-story${isEsg ? " lead-story--esg" : ""}${isRead ? " is-read" : ""}" data-story-id="${escapeHtml(story.id)}" data-story-url="${escapeHtml(story.url)}" data-section="${escapeHtml(story.section || "business_tech")}">
      <div class="lead-story__primary">
        <h3 class="lead-story__headline">
          <a href="${escapeHtml(story.url)}" target="_blank" rel="noopener noreferrer" data-story-link="${escapeHtml(story.id)}">${escapeHtml(story.title)}</a>
        </h3>
        <div class="story-meta">
          <span class="story-meta__item story-meta__score" role="button" data-toggle-story="${escapeHtml(story.id)}" aria-expanded="${isOpen ? "true" : "false"}" aria-controls="${escapeHtml(drawerId)}" title="${escapeHtml(SCORE_TOOLTIP)}" tabindex="0">重要性 ${escapeHtml(story.score)}</span>
          <span class="story-meta__item">${escapeHtml(story.source)}</span>
          <span class="story-meta__item">${escapeHtml(sectionLabel)}</span>
          ${opinionBadge}
          <time class="story-meta__item" datetime="${escapeHtml(story.publishedAt || "")}">${escapeHtml(formatTime(story.publishedAt))}</time>
          <span class="story-actions">
            <button type="button" class="cite-btn" data-copy-cite="${escapeHtml(story.id)}" aria-label="複製此篇報導引用格式" title="複製學術／筆記引用格式">引用</button>
            <button type="button" class="bookmark-btn" data-bookmark-story="${escapeHtml(story.id)}" aria-pressed="${isSaved ? "true" : "false"}" aria-label="${isSaved ? "取消收藏" : "收藏此篇報導"}" title="${isSaved ? "取消收藏" : "收藏此篇報導"}">${isSaved ? "★" : "☆"}</button>
          </span>
        </div>
        ${isEsg ? renderEsgPillars(story) : ""}
        ${renderLeadMedia(story, idx)}
        <p class="lead-story__summary">${escapeHtml(story.summary)}</p>
        ${factsDisclosureHtml}
        ${renderFactcheckDrawer(story, isOpen, idScope)}
      </div>
      <aside class="perspective-panel" aria-label="頭條 ${idx + 1} ${asideTitle}">
        <button type="button" class="perspective-mobile-toggle" data-toggle-perspective="${escapeHtml(story.id)}" aria-expanded="${isPerspOpen ? "true" : "false"}" aria-controls="${escapeHtml(perspBodyId)}">
          <span>${asideTitle}</span>
          <span data-toggle-label>${isPerspOpen ? "收合" : "展開"}</span>
        </button>
        <div id="${escapeHtml(perspBodyId)}" class="perspective-panel__body" data-open="${isPerspOpen ? "true" : "false"}" aria-hidden="${mobilePerspClosed ? "true" : "false"}"${mobilePerspClosed ? " inert" : ""}>
          <div class="perspective-panel__inner">
            <div>
              <div class="perspective-panel__head">
                <h4>${asideTitle}</h4>
                <p class="perspective-panel__sub">${escapeHtml(asideSub)}</p>
              </div>
              ${asideBodyHtml}
            </div>
            ${
              story.unverified_notice
                ? `<div class="unverified-callout unverified-callout--warn" role="note">
                    <strong>單源提示：</strong>${escapeHtml(story.unverified_notice)}
                  </div>`
                : hasMultiPersp
                ? `<div class="unverified-callout" role="note">
                    <strong>多源核實：</strong>核心數據已經具名媒體或公開資料交叉確認。
                  </div>`
                : `<div class="unverified-callout" role="note">
                    <strong>編輯核實：</strong>由 ${escapeHtml(story.source)} 具名報導，含完整公開數據與事件脈絡。
                  </div>`
            }
          </div>
        </div>
      </aside>
    </article>`;
  }

  function renderSecondaryCard(story, sectionHint, idScope = "front") {
    const isOpen = state.expandedIds.has(story.id);
    const isSaved = isStorySaved(story.url, story.id);
    const isRead = isStoryRead(story.url, story.id);
    const hasImg = Boolean(story.imageUrl);
    const secKey = normalizeSectionKey(sectionHint !== undefined ? sectionHint : story.section);
    const cardClass = getStoryCardClass(secKey, isRead);
    const esgPillarsHtml = secKey === "esg" ? renderEsgPillars(story) : "";
    const opinionBadge = story.articleType === "opinion" ? `<span class="story-meta__item story-meta__opinion">評論觀點</span>` : "";

    const bodyHtml = hasImg
      ? `<div class="story-card__body-split">
          <p class="story-card__summary">${escapeHtml(story.summary)}</p>
          <figure class="story-card__thumb">
            <img src="${escapeHtml(story.imageUrl)}" alt="${escapeHtml(story.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fallback-thumb="${escapeHtml(story.id)}" />
          </figure>
        </div>`
      : `<p class="story-card__summary">${escapeHtml(story.summary)}</p>`;

    const drawerId = `drawer-${idScope}-${story.id}`;

    return `<article class="${cardClass}" data-story-id="${escapeHtml(story.id)}" data-story-url="${escapeHtml(story.url)}" data-section="${escapeHtml(secKey)}">
      <h3 class="story-card__headline">
        <a href="${escapeHtml(story.url)}" target="_blank" rel="noopener noreferrer" data-story-link="${escapeHtml(story.id)}">${escapeHtml(story.title)}</a>
      </h3>
      <div class="story-meta">
        <span class="story-meta__item story-meta__score" role="button" data-toggle-story="${escapeHtml(story.id)}" aria-expanded="${isOpen ? "true" : "false"}" aria-controls="${escapeHtml(drawerId)}" title="${escapeHtml(SCORE_TOOLTIP)}" tabindex="0">重要性 ${escapeHtml(story.score)}</span>
        <span class="story-meta__item">${escapeHtml(story.mediaCount)} 家報導</span>
        <span class="story-meta__item">${escapeHtml(story.source)}</span>
        ${opinionBadge}
        <time class="story-meta__item" datetime="${escapeHtml(story.publishedAt || "")}">${escapeHtml(formatTime(story.publishedAt))}</time>
        <span class="story-actions">
          <button type="button" class="cite-btn" data-copy-cite="${escapeHtml(story.id)}" aria-label="複製此篇報導引用格式" title="複製學術／筆記引用格式">引用</button>
          <button type="button" class="bookmark-btn" data-bookmark-story="${escapeHtml(story.id)}" aria-pressed="${isSaved ? "true" : "false"}" aria-label="${isSaved ? "取消收藏" : "收藏此篇報導"}" title="${isSaved ? "取消收藏" : "收藏此篇報導"}">${isSaved ? "★" : "☆"}</button>
        </span>
      </div>
      ${esgPillarsHtml}
      ${bodyHtml}
      ${
        story.unverified_notice
          ? `<div class="unverified-callout unverified-callout--warn" role="note">
              <strong>單源提示：</strong>${escapeHtml(story.unverified_notice)}
            </div>`
          : ""
      }
      ${renderFactcheckDrawer(story, isOpen, idScope)}
    </article>`;
  }

  function filterStories(stories, sectionOnly) {
    const matcher = buildSearchMatcher(state.query);
    const applyPillar = sectionOnly === "esg" && !state.savedOnly && state.esgPillar !== "all";
    const applyHideRead = state.hideRead && !state.savedOnly;
    return stories.filter((s) => {
      if (sectionOnly && s.section !== sectionOnly) return false;
      if (applyHideRead && isStoryRead(s.url, s.id)) return false;
      if (applyPillar && !matchesEsgPillar(s, state.esgPillar)) return false;
      if (!matcher) return true;
      const hay =
        s._searchHay ||
        [
          s.title,
          s.summary,
          s.source,
          s.section,
          getSectionLabel(s.section),
          ...(s.esgDimensions || []),
          ...(s.impactCategories || []),
          ...(s.core_facts || []).map((f) => f.text),
          ...(s.media_perspectives || []).map((p) => `${p.media} ${p.headline} ${p.focus}`),
        ]
          .join(" ")
          .toLowerCase();
      return matcher(hay);
    });
  }

  function filterMarketItems(items) {
    const matcher = buildSearchMatcher(state.query);
    if (!matcher) return items;
    return items.filter((it) => {
      const hay =
        it._searchHay ||
        `${it.id || ""} ${it.label || ""} ${it.symbol || ""} ${it.light || ""} ${it.market || ""} ${it.categoryLabel || ""}`.toLowerCase();
      return matcher(hay);
    });
  }

  function buildTradingViewHeatmapUrl(dataSource, theme) {
    const colorTheme = theme === "dark" ? "dark" : "light";
    const config = {
      exchanges: [],
      dataSource: dataSource,
      grouping: "sector",
      blockSize: "market_cap_basic",
      blockColor: "change",
      locale: "zh_TW",
      symbolUrl: "",
      colorTheme: colorTheme,
      hasTopBar: false,
      isDataSetEnabled: false,
      isZoomEnabled: true,
      hasSymbolTooltip: true,
      isMonoSize: false,
      width: "100%",
      height: "100%",
    };
    return `https://www.tradingview-widget.com/embed-widget/stock-heatmap/?locale=zh_TW&theme=${encodeURIComponent(colorTheme)}#${encodeURIComponent(JSON.stringify(config))}`;
  }

  function syncTradingViewHeatmapTheme(theme) {
    const allMkts = document.getElementById("all-markets-section");
    if (!allMkts || allMkts.hidden) return;
    const iframe = document.getElementById("tv-heatmap-iframe");
    if (!iframe) return;
    const ds = iframe.getAttribute("data-tv-source");
    if (!ds) return;
    const nextUrl = buildTradingViewHeatmapUrl(ds, theme);
    if (iframe.getAttribute("src") !== nextUrl) {
      const wrap = iframe.closest("[data-tv-wrap]");
      if (wrap) {
        wrap.setAttribute("data-loaded", "false");
        const msg = wrap.querySelector("[data-tv-skeleton-msg]");
        if (msg) msg.textContent = "正在載入 TradingView 互動式美股熱圖…";
      }
      iframe.setAttribute("src", nextUrl);
      bindTradingViewIframeLoader();
    }
  }

  function classifyHeatBucket(pct) {
    const v = Number(pct || 0);
    if (v >= 3.0) return "up-strong";
    if (v >= 1.0) return "up-mid";
    if (v > 0.05) return "up-soft";
    if (v <= -3.0) return "down-strong";
    if (v <= -1.0) return "down-mid";
    if (v < -0.05) return "down-soft";
    return "flat";
  }

  function buildTradingViewSymbolUrl(item) {
    const sym = String(item.symbol || "");
    if (TV_SPECIAL_URLS[sym]) return TV_SPECIAL_URLS[sym];
    if (item.market === "tw") {
      const isOtc = /\.TWO$/i.test(sym);
      const code = sym.replace(/\.TWO?$/i, "");
      const exchange = isOtc ? "TPEX" : "TWSE";
      return `https://tw.tradingview.com/symbols/${exchange}-${encodeURIComponent(code)}/`;
    }
    const cleanUs = sym.replace("-", ".");
    return `https://tw.tradingview.com/symbols/${encodeURIComponent(cleanUs)}/`;
  }

  function computeTreemapRects(entries, x, y, w, h, aspect) {
    if (!entries.length) return [];
    if (entries.length === 1) {
      return [{ entry: entries[0], x, y, w, h }];
    }
    const sorted = [...entries].sort((a, b) => b.weight - a.weight);
    const total = sorted.reduce((acc, e) => acc + e.weight, 0) || 1;

    let splitIdx = 1;
    if (sorted[0].weight / total < 0.36) {
      let acc = 0;
      let bestDiff = Infinity;
      for (let i = 0; i < sorted.length - 1; i++) {
        acc += sorted[i].weight;
        const diff = Math.abs(acc / total - 0.5);
        if (diff < bestDiff) {
          bestDiff = diff;
          splitIdx = i + 1;
        }
      }
    }

    const groupA = sorted.slice(0, splitIdx);
    const groupB = sorted.slice(splitIdx);
    const weightA = groupA.reduce((acc, e) => acc + e.weight, 0);
    const ratioA = Math.max(0.08, Math.min(0.92, weightA / total));

    if (w * aspect >= h) {
      const wA = w * ratioA;
      return [
        ...computeTreemapRects(groupA, x, y, wA, h, aspect),
        ...computeTreemapRects(groupB, x + wA, y, w - wA, h, aspect),
      ];
    }
    const hA = h * ratioA;
    return [
      ...computeTreemapRects(groupA, x, y, w, hA, aspect),
      ...computeTreemapRects(groupB, x, y + hA, w, h - hA, aspect),
    ];
  }

  function computeTreemapItemWeight(it) {
    const mc = Number(it.marketCap);
    if (Number.isFinite(mc) && mc > 0) {
      return Math.pow(mc, 0.52);
    }
    const val = Math.max(1, Number(it.value || 1));
    const vol = Math.max(1e5, Number(it.volume || 1e6));
    return Math.pow(val * vol, 0.45);
  }

  function renderSectorTreemapHeatmap(rawGroupData, convention, filterMode) {
    const groupData = normalizeEditionGroup(rawGroupData);
    if (!groupData || !Array.isArray(groupData.items)) {
      return `<p class="heatmap-caption">目前尚無市場行情資料。</p>`;
    }

    const rawCats = Array.isArray(groupData.categories) && groupData.categories.length
      ? groupData.categories.filter((c) => c.key !== "tw_index" && c.key !== "us_index")
      : [{ key: "all", label: convention === "tw" ? "台股" : "美股", items: groupData.items.filter((x) => x.group !== "index") }];

    const selectedCats = rawCats.filter((c) => {
      if (filterMode === "etf") return c.key === "tw_etf";
      if (filterMode === "stocks") return c.key !== "tw_etf";
      return true;
    });

    const sectors = selectedCats
      .map((cat) => {
        const items = filterMarketItems(cat.items || []);
        if (!items.length) return null;
        const weighted = items.map((it) => ({
          item: it,
          weight: computeTreemapItemWeight(it),
        }));
        const sumW = weighted.reduce((acc, x) => acc + x.weight, 0);
        const sectorWeight =
          cat.key === "tw_etf"
            ? Math.max(sumW, 1) * 1.15
            : Math.pow(Math.max(sumW, 1), 0.78);
        return {
          key: cat.key,
          label: cat.label,
          items: weighted,
          weight: sectorWeight,
        };
      })
      .filter(Boolean);

    if (!sectors.length) {
      return `<p class="heatmap-caption">無符合檢索條件之熱圖標的。</p>`;
    }

    const containerEl = document.getElementById("all-markets-section") || document.querySelector(".page-frame");
    const refW = Math.max(820, Math.min(1304, (containerEl?.clientWidth || window.innerWidth - 96) || 1180));
    const refH = 560;
    const canvasAspect = refW / refH;
    const sectorRects = computeTreemapRects(sectors, 0, 0, 100, 100, canvasAspect);

    const sectorHtml = sectorRects
      .map(({ entry: sec, x, y, w, h }) => {
        const secPxW = (refW * w) / 100;
        const secPxH = Math.max(40, (refH * h) / 100 - 24);
        const secAspect = Math.max(0.4, secPxW / secPxH);
        const nodeRects = computeTreemapRects(sec.items, 0, 0, 100, 100, secAspect);
        const nodesHtml = nodeRects
          .map(({ entry, x: nx, y: ny, w: nw, h: nh }) => {
            const it = entry.item;
            const pct = Number(it.changePct || 0);
            const chg = Number(it.change || 0);
            const sign = pct > 0 ? "+" : "";
            const chgSign = chg > 0 ? "+" : "";
            const bucket = classifyHeatBucket(pct);
            const code = String(it.symbol || "").replace(/\.TWO?$/i, "");
            const digits = typeof it.digits === "number" ? it.digits : 2;
            const valStr = formatNumber(it.value, digits);
            const chgStr = formatNumber(chg, digits);

            const pxW = (secPxW * nw) / 100;
            const pxH = (secPxH * nh) / 100;

            let tier = "xs";
            if (pxW >= 180 && pxH >= 120) tier = "xl";
            else if (pxW >= 128 && pxH >= 86) tier = "lg";
            else if (pxW >= 88 && pxH >= 60) tier = "md";
            else if (pxW >= 58 && pxH >= 38) tier = "sm";

            const showCode = pxW >= 88 && pxH >= 64;
            const showMeta = pxW >= 145 && pxH >= 98;
            const showPct = pxW >= 46 && pxH >= 32;
            const primaryText = pxW < 48 ? code : it.label;

            const ariaTip = `${it.label} (${code}) 現價 ${valStr}${it.unit ? " " + it.unit : ""} 漲跌 ${chgSign}${chgStr} (${sign}${pct.toFixed(2)}%)${it.mktcapView ? " 市值 " + it.mktcapView : ""}`;
            return `<a class="tv-treemap-node" data-quote-id="${escapeHtml(it.id || "")}" data-heat="${bucket}" data-tier="${tier}" data-tt-name="${escapeHtml(it.label)}" data-tt-code="${escapeHtml(code)}" data-tt-price="${escapeHtml(valStr)}${it.unit ? " " + escapeHtml(it.unit) : ""}" data-tt-chg="${chgSign}${escapeHtml(chgStr)} (${sign}${pct.toFixed(2)}%)" data-tt-cap="${escapeHtml(it.mktcapView || "")}" data-tt-asof="${escapeHtml(it.asOf || "")}" style="left:${nx.toFixed(3)}%;top:${ny.toFixed(3)}%;width:${nw.toFixed(3)}%;height:${nh.toFixed(3)}%;" href="${escapeHtml(buildTradingViewSymbolUrl(it))}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(ariaTip)}">
              ${showCode ? `<span class="tv-treemap-node__code">${escapeHtml(code)}</span>` : ""}
              <span class="tv-treemap-node__name">${escapeHtml(primaryText)}</span>
              ${showPct ? `<span class="tv-treemap-node__pct">${sign}${pct.toFixed(2)}%</span>` : ""}
              ${showMeta ? `<span class="tv-treemap-node__meta">${escapeHtml(valStr)}${it.mktcapView ? ` · ${escapeHtml(it.mktcapView)}` : ""}</span>` : ""}
            </a>`;
          })
          .join("");

        return `<section class="tv-treemap-sector" style="left:${x.toFixed(3)}%;top:${y.toFixed(3)}%;width:${w.toFixed(3)}%;height:${h.toFixed(3)}%;" aria-label="${escapeHtml(sec.label)}">
          <div class="tv-treemap-sector__head">
            <span>${escapeHtml(sec.label)} ›</span>
          </div>
          <div class="tv-treemap-sector__body">${nodesHtml}</div>
        </section>`;
      })
      .join("");

    const mobileHtml = sectors
      .map((sec) => {
        const sorted = [...sec.items].sort((a, b) => b.weight - a.weight);
        const totalW = sorted.reduce((acc, x) => acc + x.weight, 0) || 1;
        const tilesHtml = sorted
          .map(({ item: it, weight }, idx) => {
            const pct = Number(it.changePct || 0);
            const sign = pct > 0 ? "+" : "";
            const bucket = classifyHeatBucket(pct);
            const code = String(it.symbol || "").replace(/\.TWO?$/i, "");
            const digits = typeof it.digits === "number" ? it.digits : 2;
            const valStr = formatNumber(it.value, digits);
            const isHero = idx === 0 && (weight / totalW >= 0.16 || sorted.length % 2 === 1);
            const priceText = isHero && it.mktcapView ? `${valStr} · ${it.mktcapView}` : valStr;
            return `<a class="tw-mobile-tile${isHero ? " tw-mobile-tile--hero" : ""}" data-quote-id="${escapeHtml(it.id || "")}" data-heat="${bucket}" href="${escapeHtml(buildTradingViewSymbolUrl(it))}" target="_blank" rel="noopener noreferrer">
              <div class="tw-mobile-tile__top">
                <span class="tw-mobile-tile__name">${escapeHtml(it.label)}</span>
                <span class="tw-mobile-tile__code">${escapeHtml(code)}</span>
              </div>
              <div class="tw-mobile-tile__bottom">
                <span class="tw-mobile-tile__pct">${sign}${pct.toFixed(2)}%</span>
                <span class="tw-mobile-tile__price">${escapeHtml(priceText)}</span>
              </div>
            </a>`;
          })
          .join("");
        return `<section class="tw-mobile-sector" aria-label="${escapeHtml(sec.label)}">
          <h3 class="tw-mobile-sector__head">${escapeHtml(sec.label)}</h3>
          <div class="tw-mobile-grid">${tilesHtml}</div>
        </section>`;
      })
      .join("");

    const tvExternalTwUrl =
      "https://tw.tradingview.com/heatmap/stock/#%7B%22dataSource%22%3A%22AllTW%22%2C%22blockColor%22%3A%22change%22%2C%22blockSize%22%3A%22market_cap_basic%22%2C%22grouping%22%3A%22sector%22%7D";
    const captionHtml =
      convention === "tw"
        ? `<p class="heatmap-caption"><span>台股慣例：漲紅跌綠｜依即時市值與成交權重比例繪製（滑過檢視詳情，點擊開啟站內走勢圖與相關新聞，Cmd/Ctrl+點擊直開 TradingView）。</span><a href="${tvExternalTwUrl}" target="_blank" rel="noopener noreferrer">開啟 TradingView 官網台股熱圖 ↗</a></p>`
        : `<p class="heatmap-caption"><span>美股慣例：漲綠跌紅｜點擊任一色塊可開啟站內走勢圖與相關新聞，Cmd/Ctrl+點擊直開 TradingView。</span></p>`;

    return `<div class="tv-treemap-canvas" data-market-convention="${convention}">${sectorHtml}</div><div class="tw-mobile-heatmap" data-market-convention="${convention}">${mobileHtml}</div>${captionHtml}`;
  }

  function formatSyncClock(dt) {
    if (!dt) return "";
    const hh = String(dt.getHours()).padStart(2, "0");
    const mm = String(dt.getMinutes()).padStart(2, "0");
    const ss = String(dt.getSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }

  function getLiveSyncText() {
    if (state.lastQuoteSyncAt) {
      return `即時報價 ${formatSyncClock(state.lastQuoteSyncAt)} · 每 60 秒自動同步`;
    }
    return "每 60 秒自動同步即時報價";
  }

  function getHeatmapSourcesForScope(scope) {
    const twList = [
      { id: "tw_stocks", label: "台股市值" },
      { id: "tw_etf", label: "台股ETF" },
    ];
    const usList = [
      { id: "AllUSA", label: "美股市值" },
      { id: "SPX500", label: "美股S&P" },
      { id: "NASDAQ100", label: "美股 NASDAQ" },
    ];

    if (scope === "tw") return twList;
    if (scope === "us") return usList;
    return [...twList, ...usList];
  }

  function buildMacroBoardData(payload) {
    const macroItems =
      payload?.macro_indicators ||
      payload?.macro?.macro_indicators ||
      payload?.macro?.items ||
      [];
    if (!Array.isArray(macroItems) || macroItems.length === 0) return null;

    let cats = Array.isArray(payload?.macro?.categories) && payload.macro.categories.length
      ? payload.macro.categories
      : null;
    if (!cats) {
      const catMap = new Map();
      for (const it of macroItems) {
        const ck = it.category || "macro";
        if (!catMap.has(ck)) {
          catMap.set(ck, { key: ck, label: it.categoryLabel || "全球總經與原物料", items: [] });
        }
        catMap.get(ck).items.push(it);
      }
      cats = Array.from(catMap.values());
    }
    return {
      title: "全球總經與原物料",
      description: "涵蓋公債殖利率、主要匯率、能源、貴金屬、工業金屬、農產品與風險波動指標",
      categories: cats,
      items: macroItems,
    };
  }

  function getBoardsForScope(payload, scope) {
    const edMap =
      payload?.edition_markets ||
      payload?.macro?.edition_markets ||
      state.editionMarketsCache ||
      {};
    const twData = normalizeEditionGroup(edMap.evening || state.editionMarketsCache.evening);
    const usData = normalizeEditionGroup(edMap.morning || state.editionMarketsCache.morning);
    const macroData = buildMacroBoardData(payload);

    const boards = [];
    if ((scope === "all" || scope === "tw") && twData) {
      boards.push({ data: twData, conv: "tw", fallbackTitle: "台股大盤、ETF 與核心產業表現", fallbackDesc: "台股慣例：漲紅跌綠" });
    }
    if ((scope === "all" || scope === "us") && usData) {
      boards.push({ data: usData, conv: "us", fallbackTitle: "美股四大指數、科技巨頭與金融龍頭表現", fallbackDesc: "美股慣例：+ 漲綠 / - 跌紅" });
    }
    if ((scope === "all" || scope === "macro") && macroData) {
      boards.push({ data: macroData, conv: "us", fallbackTitle: "全球總經與原物料", fallbackDesc: "涵蓋公債殖利率、匯率、能源、原物料與風險波動" });
    }
    return { boards, twData, usData };
  }

  function renderMarketBoardsHtml(boards) {
    let totalMarketHits = 0;
    const boardBlocks = [];

    for (const b of boards) {
      const groupData = b.data;
      if (!groupData || !Array.isArray(groupData.items) || groupData.items.length === 0) continue;
      const cats = Array.isArray(groupData.categories) && groupData.categories.length
        ? groupData.categories
        : [
            { key: "indices", label: "主要指數", items: groupData.indices || groupData.items.filter((x) => x.group === "index") },
            { key: "stocks", label: "重點標的", items: groupData.stocks || groupData.items.filter((x) => x.group !== "index") },
          ];

      const catBlocks = [];
      for (const cat of cats) {
        const items = filterMarketItems(cat.items || []);
        if (items.length === 0) continue;
        totalMarketHits += items.length;
        const cols = items.length <= 2 ? "2" : items.length === 3 || items.length === 6 ? "3" : "4";
        catBlocks.push(`<div class="market-ledger-group">
          <h3>${escapeHtml(cat.label)}</h3>
          <div class="market-grid" data-cols="${cols}">
            ${items.map((item) => renderMarketCell(item, "market-cell")).join("")}
          </div>
        </div>`);
      }

      if (catBlocks.length === 0) continue;
      boardBlocks.push(`<section class="macro-section market-focus-section" data-market-convention="${b.conv}">
        <div class="macro-section__head">
          <h2>${escapeHtml(groupData.title || b.fallbackTitle)}</h2>
          <p class="macro-section__note">${escapeHtml(groupData.description || b.fallbackDesc)}</p>
        </div>
        <div class="market-ledger-groups">${catBlocks.join("")}</div>
      </section>`);
    }

    return { html: boardBlocks.join(""), hits: totalMarketHits };
  }

  function renderAllMarketsTab(payload) {
    const allMktsSec = document.getElementById("all-markets-section");
    const emptyState = document.getElementById("empty-state");
    if (!allMktsSec) return;

    const edMap =
      payload.edition_markets ||
      payload.macro?.edition_markets ||
      state.editionMarketsCache ||
      {};
    if (edMap && (edMap.morning || edMap.evening)) {
      state.editionMarketsCache = { ...state.editionMarketsCache, ...edMap };
    }

    const heatmapSources = getHeatmapSourcesForScope(state.marketScope);
    if (!state.heatmapPinned && state.marketScope === "all") {
      state.heatmapSource = state.focusMarket === "evening" ? "tw_stocks" : "AllUSA";
    }
    if (!heatmapSources.some((s) => s.id === state.heatmapSource)) {
      state.heatmapSource = heatmapSources[0]?.id || "tw_stocks";
    }

    const theme = getEffectiveTheme();
    const marketsKey = `${payload.generatedAt || ""}|${state.lastQuoteSyncAt?.getTime() || 0}|${state.marketScope}|${state.heatmapSource}|${state.heatmapCollapsed}|${theme}|${state.query.trim()}`;
    if (renderCache.marketsKey === marketsKey && allMktsSec.childElementCount > 0) {
      setRegionVisible(allMktsSec, true);
      if (emptyState) setRegionVisible(emptyState, allMktsSec.dataset.empty === "true");
      return;
    }

    const { boards, twData } = getBoardsForScope(payload, state.marketScope);

    const scopeToolbarHtml = `<div class="markets-hub-toolbar">
      <div class="markets-scope-tabs" role="group" aria-label="篩選市場區域">
        <button type="button" class="archive-sec-btn" data-market-scope="all" aria-pressed="${state.marketScope === "all" ? "true" : "false"}">全部</button>
        <button type="button" class="archive-sec-btn" data-market-scope="tw" aria-pressed="${state.marketScope === "tw" ? "true" : "false"}">台股</button>
        <button type="button" class="archive-sec-btn" data-market-scope="us" aria-pressed="${state.marketScope === "us" ? "true" : "false"}">美股</button>
        <button type="button" class="archive-sec-btn" data-market-scope="macro" aria-pressed="${state.marketScope === "macro" ? "true" : "false"}">總經</button>
      </div>
      <div class="markets-hub-toolbar__right">
        <span class="markets-live-status" data-live-quote-status>${escapeHtml(getLiveSyncText())}</span>
        <button type="button" class="utility-btn" data-refresh-quotes title="立即抓取最新即時報價">↻ 即時報價</button>
        <button type="button" class="utility-btn" data-toggle-heatmap aria-pressed="${state.heatmapCollapsed ? "true" : "false"}">${state.heatmapCollapsed ? "展開股票熱圖" : "收合股票熱圖"}</button>
      </div>
    </div>`;

    const isTwHeatmap = state.heatmapSource.startsWith("tw_");
    const heatmapHeading = isTwHeatmap ? "台股股票熱圖" : "美股股票熱圖";

    let heatmapBodyHtml = "";
    if (!state.heatmapCollapsed) {
      if (state.heatmapSource === "tw_stocks") {
        heatmapBodyHtml = `<div data-treemap-container>${renderSectorTreemapHeatmap(twData, "tw", "stocks")}</div>`;
      } else if (state.heatmapSource === "tw_etf") {
        heatmapBodyHtml = `<div data-treemap-container>${renderSectorTreemapHeatmap(twData, "tw", "etf")}</div>`;
      } else {
        const tvUrl = buildTradingViewHeatmapUrl(state.heatmapSource, theme);
        const tvExtUrl = `https://tw.tradingview.com/heatmap/stock/#%7B%22dataSource%22%3A%22${encodeURIComponent(state.heatmapSource)}%22%7D`;
        heatmapBodyHtml = `<div class="heatmap-frame-wrap" data-tv-wrap data-loaded="false">
          <div class="heatmap-skeleton" data-tv-skeleton>
            <div class="heatmap-skeleton__bar"></div>
            <p data-tv-skeleton-msg>正在載入 TradingView 互動式美股熱圖…</p>
            <a class="yutinghao-btn yutinghao-btn--secondary" href="${tvExtUrl}" target="_blank" rel="noopener noreferrer">直接開啟 TradingView 官網熱圖 ↗</a>
          </div>
          <iframe id="tv-heatmap-iframe" class="heatmap-iframe" data-tv-source="${escapeHtml(state.heatmapSource)}" src="${escapeHtml(tvUrl)}" title="TradingView 互動式美股熱圖" loading="lazy"></iframe>
        </div>
        <p class="heatmap-caption"><span>資料來源：TradingView 官方即時美股熱圖（依市值面積與當日漲跌幅著色，支援滾輪縮放、產業鑽取與深／淺色主題自動切換）。</span><a href="${tvExtUrl}" target="_blank" rel="noopener noreferrer">開啟官網全螢幕 ↗</a></p>`;
      }
    }

    const heatmapPanelHtml = `<section id="heatmap-section" class="heatmap-panel" aria-labelledby="heatmap-heading">
      <div class="heatmap-header">
        <h2 id="heatmap-heading">${escapeHtml(heatmapHeading)}</h2>
        <div class="heatmap-tabs" role="group" aria-label="切換股票熱圖市場">
          ${heatmapSources
            .map(
              (src) =>
                `<button type="button" class="archive-sec-btn" data-heatmap-source="${escapeHtml(src.id)}" aria-pressed="${state.heatmapSource === src.id ? "true" : "false"}">${escapeHtml(src.label)}</button>`
            )
            .join("")}
        </div>
      </div>
      ${heatmapBodyHtml}
    </section>`;

    const renderedBoards = renderMarketBoardsHtml(boards);

    if (renderedBoards.hits === 0 && state.query.trim()) {
      setRegionVisible(allMktsSec, true);
      allMktsSec.dataset.empty = "true";
      allMktsSec.innerHTML = scopeToolbarHtml;
      renderCache.marketsKey = marketsKey;
      showEmptyState({
        title: "無符合條件之市場標的",
        message: "目前檢索字詞下沒有相符的台美股或總經報價，請重設檢索以瀏覽完整行情。",
        showArchiveJump: false,
      });
      return;
    }

    if (emptyState) setRegionVisible(emptyState, false);
    setRegionVisible(allMktsSec, true);
    allMktsSec.dataset.empty = "false";
    allMktsSec.innerHTML =
      scopeToolbarHtml +
      (state.marketScope !== "macro" ? heatmapPanelHtml : "") +
      `<div data-markets-boards-container>${renderedBoards.html}</div>`;
    renderCache.marketsKey = marketsKey;

    bindTradingViewIframeLoader();
  }

  function bindTradingViewIframeLoader() {
    const iframe = document.getElementById("tv-heatmap-iframe");
    const wrap = iframe?.closest("[data-tv-wrap]");
    if (!iframe || !wrap) return;
    let settled = false;
    const markDone = () => {
      settled = true;
      wrap.setAttribute("data-loaded", "true");
    };
    iframe.addEventListener("load", markDone, { once: true });
    setTimeout(() => {
      if (!settled && wrap.isConnected) {
        const msg = wrap.querySelector("[data-tv-skeleton-msg]");
        if (msg) msg.textContent = "TradingView 外部熱圖回應較慢，請稍候或點擊下方前往官網檢視";
      }
    }, 7000);
  }

  function deriveBriefingTargets(payload, ptsCount) {
    const explicit = Array.isArray(payload?.dailyBriefing?.targets) ? payload.dailyBriefing.targets : [];
    const stories = Array.isArray(payload?.stories) ? payload.stories : [];
    const fallbackLeadId =
      (Array.isArray(payload?.leadIds) && payload.leadIds[0]) || stories[0]?.id || "";
    const fallbackEsgId = stories.find((s) => s.section === "esg")?.id || stories[1]?.id || "";
    const out = [];
    for (let i = 0; i < ptsCount; i++) {
      const t = explicit[i];
      if (t && t.type === "story" && t.id) {
        out.push({ type: "story", id: String(t.id) });
      } else if (t && t.type === "tab" && t.tab) {
        out.push({ type: "tab", tab: String(t.tab) });
      } else if (i === 0 && fallbackLeadId) {
        out.push({ type: "story", id: fallbackLeadId });
      } else if (i === 1 && fallbackEsgId) {
        out.push({ type: "story", id: fallbackEsgId });
      } else if (i === 2) {
        out.push({ type: "tab", tab: "markets" });
      } else {
        out.push(null);
      }
    }
    return out;
  }

  function renderExecBriefing(payload) {
    const sec = document.getElementById("exec-briefing-section");
    const list = document.getElementById("exec-briefing-list");
    if (!sec || !list) return;
    const pts = Array.isArray(payload?.dailyBriefing?.points) ? payload.dailyBriefing.points.slice(0, 3) : [];
    if (!pts.length || state.tab !== "all" || state.query.trim() || state.savedOnly) {
      setRegionVisible(sec, false);
      return;
    }
    const targets = deriveBriefingTargets(payload, pts.length);
    const key = `${payload.generatedAt || ""}|${pts.length}|${targets.map((t) => (t ? `${t.type}:${t.id || t.tab}` : "")).join(",")}`;
    setRegionVisible(sec, true);
    const hasInteractiveBtns = Boolean(list.querySelector(".exec-briefing__btn"));
    if (renderCache.execBriefingKey === key && list.childElementCount > 0 && hasInteractiveBtns) return;
    list.innerHTML = pts
      .map((pt, i) => {
        const t = targets[i];
        if (t && t.type === "story" && t.id) {
          return `<li><button type="button" class="exec-briefing__btn" data-briefing-story="${escapeHtml(t.id)}"><span class="exec-briefing__idx">0${i + 1}</span><span class="exec-briefing__text">${escapeHtml(pt)}</span><span class="exec-briefing__arrow" aria-hidden="true">↗</span></button></li>`;
        }
        if (t && t.type === "tab" && t.tab) {
          return `<li><button type="button" class="exec-briefing__btn" data-briefing-tab="${escapeHtml(t.tab)}"><span class="exec-briefing__idx">0${i + 1}</span><span class="exec-briefing__text">${escapeHtml(pt)}</span><span class="exec-briefing__arrow" aria-hidden="true">→</span></button></li>`;
        }
        return `<li><span class="exec-briefing__idx">0${i + 1}</span><span class="exec-briefing__text">${escapeHtml(pt)}</span></li>`;
      })
      .join("");
    renderCache.execBriefingKey = key;
  }

  function computeChartPointIndex(relX, width, padX, count) {
    if (!Number.isFinite(count) || count <= 1) return 0;
    const span = Math.max(1, width - padX * 2);
    const norm = Math.max(0, Math.min(1, (relX - padX) / span));
    return Math.max(0, Math.min(count - 1, Math.round(norm * (count - 1))));
  }

  function buildHistoryDates(asOf, count, isMonthly = false) {
    const n = Math.max(0, Number(count || 0));
    if (!n) return [];
    const baseStr = String(asOf || "").trim();
    const out = new Array(n);
    if (isMonthly && /^\d{4}-\d{2}/.test(baseStr)) {
      const [yy, mm] = baseStr.slice(0, 7).split("-").map(Number);
      for (let i = 0; i < n; i++) {
        const d = new Date(Date.UTC(yy, mm - 1 - (n - 1 - i), 1));
        out[i] = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      }
      return out;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(baseStr)) {
      const [yy, mm, dd] = baseStr.split("-").map(Number);
      const cur = new Date(Date.UTC(yy, mm - 1, dd));
      out[n - 1] = baseStr;
      for (let i = n - 2; i >= 0; i--) {
        cur.setUTCDate(cur.getUTCDate() - 1);
        while (cur.getUTCDay() === 0 || cur.getUTCDay() === 6) {
          cur.setUTCDate(cur.getUTCDate() - 1);
        }
        out[i] = `${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, "0")}-${String(cur.getUTCDate()).padStart(2, "0")}`;
      }
      return out;
    }
    for (let i = 0; i < n; i++) {
      out[i] = `第 ${i + 1} 期`;
    }
    return out;
  }

  function buildLargeChartSvg(history, trend, market, { isMonthly = false } = {}) {
    const pts = Array.isArray(history) ? history.map(Number).filter((n) => Number.isFinite(n)) : [];
    if (pts.length < 2) {
      return { svg: "", min: null, max: null, count: pts.length, coords: [], pts };
    }
    const w = 460;
    const h = 140;
    const padX = 12;
    const padY = 14;
    const min = Math.min(...pts);
    const max = Math.max(...pts);
    const span = max - min || 1;
    const coords = pts.map((v, i) => {
      const x = padX + (i / (pts.length - 1)) * (w - padX * 2);
      const y = h - padY - ((v - min) / span) * (h - padY * 2);
      return [x, y];
    });
    const linePts = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    const areaPts = `${padX},${h - padY} ${linePts} ${w - padX},${h - padY}`;
    const last = coords[coords.length - 1];
    const strokeVar = resolveChartStroke(trend, market);
    const periodLabel = isMonthly ? `近 ${pts.length} 期` : `近 ${pts.length} 交易日`;
    const svg = `<svg data-interactive-chart viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeHtml(periodLabel)}走勢折線圖">
      <line x1="${padX}" y1="${padY}" x2="${w - padX}" y2="${padY}" stroke="var(--color-rule)" stroke-dasharray="3 3" stroke-width="1" />
      <line x1="${padX}" y1="${h - padY}" x2="${w - padX}" y2="${h - padY}" stroke="var(--color-rule)" stroke-dasharray="3 3" stroke-width="1" />
      <polygon points="${areaPts}" fill="${strokeVar}" opacity="0.12" />
      <polyline fill="none" stroke="${strokeVar}" stroke-width="2.2" points="${linePts}" />
      <line class="chart-crosshair" x1="${last[0].toFixed(1)}" y1="${padY}" x2="${last[0].toFixed(1)}" y2="${h - padY}" stroke="var(--color-muted)" stroke-dasharray="2 2" stroke-width="1" visibility="hidden" />
      <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="4" fill="${strokeVar}" />
      <circle class="chart-hover-dot" cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="4.5" fill="var(--color-paper)" stroke="${strokeVar}" stroke-width="2.2" visibility="hidden" />
    </svg>`;
    return { svg, min, max, count: pts.length, coords, pts, w, padX, periodLabel };
  }

  function bindQuoteChartInteractions(body, chartData, item, digits) {
    const svg = body.querySelector("svg[data-interactive-chart]");
    const tip = body.querySelector(".quote-chart-tooltip");
    if (!svg || !tip || !chartData || !chartData.coords || chartData.coords.length < 2) return;
    const crosshair = svg.querySelector(".chart-crosshair");
    const hoverDot = svg.querySelector(".chart-hover-dot");
    const isMonthly = item.symbol === "NDC";
    const dates = buildHistoryDates(item.asOf, chartData.pts.length, isMonthly);

    const showPointAtClientX = (clientX) => {
      const rect = svg.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const relX = ((clientX - rect.left) / rect.width) * chartData.w;
      const idx = computeChartPointIndex(relX, chartData.w, chartData.padX, chartData.pts.length);
      const [cx, cy] = chartData.coords[idx];
      const val = chartData.pts[idx];
      if (crosshair) {
        crosshair.setAttribute("x1", cx.toFixed(1));
        crosshair.setAttribute("x2", cx.toFixed(1));
        crosshair.setAttribute("visibility", "visible");
      }
      if (hoverDot) {
        hoverDot.setAttribute("cx", cx.toFixed(1));
        hoverDot.setAttribute("cy", cy.toFixed(1));
        hoverDot.setAttribute("visibility", "visible");
      }
      tip.textContent = `${dates[idx]} · ${formatNumber(val, digits)}${item.unit ? ` ${item.unit}` : ""}`;
      setRegionVisible(tip, true);
    };

    const hideHover = () => {
      if (crosshair) crosshair.setAttribute("visibility", "hidden");
      if (hoverDot) hoverDot.setAttribute("visibility", "hidden");
      setRegionVisible(tip, false);
    };

    svg.addEventListener("pointerdown", (ev) => showPointAtClientX(ev.clientX));
    svg.addEventListener("pointermove", (ev) => showPointAtClientX(ev.clientX));
    svg.addEventListener("pointerleave", hideHover);
    svg.addEventListener("pointercancel", hideHover);
  }

  function openQuoteModal(quoteId) {
    const modal = document.getElementById("quote-modal");
    const body = document.getElementById("quote-modal-body");
    if (!modal || !body || !state.payload) return;
    const item = getAllMarketItems(state.payload).find((x) => x.id === quoteId);
    if (!item) return;

    const digits = typeof item.digits === "number" ? item.digits : 2;
    const valStr = formatNumber(item.value, digits);
    const chg = Number(item.change || 0);
    const pct = Number(item.changePct || 0);
    const sign = chg > 0 ? "+" : "";
    const trend = chg > 0 ? "up" : chg < 0 ? "down" : "flat";
    const deltaText = item.light
      ? `${item.light}（${sign}${formatNumber(chg, digits)} ${item.unit || ""}）`
      : `${sign}${formatNumber(chg, digits)} (${sign}${pct.toFixed(2)}%)`;
    const isMonthly = item.symbol === "NDC";
    const chartData = buildLargeChartSvg(item.history, trend, item.market, { isMonthly });
    const { svg, min, max, periodLabel } = chartData;
    const tvUrl = buildTradingViewSymbolUrl(item);
    const searchSpec = getQuoteSearchSpec(item);

    lastFocusedBeforeModal = document.activeElement;
    body.setAttribute("data-market", item.market || "us");
    body.innerHTML = `<div class="editorial-modal__head">
      <div>
        <h2 id="quote-modal-title">${escapeHtml(item.label)}</h2>
        <div class="editorial-modal__sub">${escapeHtml(item.symbol || "")}${item.categoryLabel ? ` · ${escapeHtml(item.categoryLabel)}` : ""}${periodLabel ? ` · ${escapeHtml(periodLabel)}` : ""}</div>
      </div>
      <button type="button" class="editorial-modal__close" data-close-modal aria-label="關閉走勢視窗">✕</button>
    </div>
    <div class="quote-modal__hero">
      <div class="quote-modal__price">${escapeHtml(valStr)}${item.unit ? ` <span class="macro-cell__unit">${escapeHtml(item.unit)}</span>` : ""}</div>
      <div class="quote-modal__delta" data-trend="${trend}">${escapeHtml(deltaText)}</div>
    </div>
    ${
      svg
        ? `<div class="quote-modal__chart">
            <div class="quote-chart-tooltip" hidden aria-hidden="true"></div>
            ${svg}
            <div class="quote-modal__range">
              <span>${escapeHtml(periodLabel)}</span>
              <span>區間低點：${escapeHtml(formatNumber(min, digits))}</span>
              <span>區間高點：${escapeHtml(formatNumber(max, digits))}</span>
              <span>資料日：${escapeHtml(item.asOf || "—")}</span>
            </div>
          </div>`
        : ""
    }
    <dl class="quote-modal__stats">
      <div><dt>資料來源</dt><dd>${escapeHtml(item.source || "即時報價")}</dd></div>
      <div><dt>${item.mktcapView ? "市值規模" : "漲跌慣例"}</dt><dd>${escapeHtml(item.mktcapView || (item.market === "tw" ? "台股漲紅跌綠" : "美股漲綠跌紅"))}</dd></div>
      <div><dt>資料日期</dt><dd>${escapeHtml(item.asOf || "—")}</dd></div>
    </dl>
    <div class="quote-modal__actions">
      <a class="yutinghao-btn" href="${escapeHtml(tvUrl)}" target="_blank" rel="noopener noreferrer">${item.symbol === "NDC" ? "前往國發會景氣專頁 ↗" : "開啟 TradingView 進階線圖 ↗"}</a>
      ${
        searchSpec
          ? `<button type="button" class="yutinghao-btn yutinghao-btn--secondary" data-search-from-quote="${escapeHtml(searchSpec.query)}">搜尋「${escapeHtml(searchSpec.label)}」相關新聞</button>`
          : ""
      }
    </div>`;
    bindQuoteChartInteractions(body, chartData, item, digits);
    setRegionVisible(modal, true);
    document.body?.classList?.add("modal-open");
    body.querySelector("[data-close-modal]")?.focus();
  }

  function openKbdModal() {
    const km = document.getElementById("kbd-modal");
    if (!km) return;
    const list = km.querySelector(".kbd-list");
    if (list) {
      const existingKeys = new Set(
        Array.from(list.querySelectorAll("kbd")).map((k) => k.textContent.trim().toLowerCase())
      );
      if (!existingKeys.has("e")) {
        const rowE = document.createElement("div");
        rowE.innerHTML = `<dt><kbd>e</kbd></dt><dd>展開／收合目前選中報導之事實查核抽屜</dd>`;
        list.appendChild(rowE);
      }
      if (!existingKeys.has("h")) {
        const rowH = document.createElement("div");
        rowH.innerHTML = `<dt><kbd>h</kbd></dt><dd>切換「隱藏已讀」閱讀模式</dd>`;
        list.appendChild(rowH);
      }
    }
    lastFocusedBeforeModal = document.activeElement;
    setRegionVisible(km, true);
    document.body?.classList?.add("modal-open");
    km.querySelector("[data-close-modal]")?.focus();
  }

  function closeAllModals() {
    const qm = document.getElementById("quote-modal");
    const km = document.getElementById("kbd-modal");
    let closed = false;
    if (qm && !qm.hidden) {
      setRegionVisible(qm, false);
      closed = true;
    }
    if (km && !km.hidden) {
      setRegionVisible(km, false);
      closed = true;
    }
    if (closed) {
      document.body?.classList?.remove("modal-open");
      if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === "function" && lastFocusedBeforeModal.isConnected) {
        lastFocusedBeforeModal.focus();
        lastFocusedBeforeModal = null;
      }
    }
    return closed;
  }

  function syncEsgPillarButtons() {
    // 依使用者確認（選項 B）：全站其他頁籤維持零數字，僅於 ESG 四構面篩選按鈕動態顯示當期／當前歸檔篇數
    const inArchive = state.tab === "archive" && state.archiveSection === "esg";
    const matcher = buildSearchMatcher(state.query);
    const applyHideRead = state.hideRead && !state.savedOnly;
    const counts = {
      "E 氣候與減碳": 0,
      "E 能源轉型與資源": 0,
      "S 勞權與公正轉型": 0,
      "G 永續揭露與金融": 0,
    };
    const pool = inArchive
      ? (Array.isArray(state.archive?.days) ? state.archive.days : []).flatMap((day) => {
          const ds = String(day.date || "");
          if (state.archiveMonth !== "all" && !ds.startsWith(state.archiveMonth)) return [];
          return (Array.isArray(day.items) ? day.items : []).filter((it) => {
            if (it.section !== "esg") return false;
            if (applyHideRead && isStoryRead(it.url, it.id || "")) return false;
            if (!matcher) return true;
            const hay =
              it._searchHay ||
              `${it.title || ""} ${it.outline || it.summary || ""} ${it.source || ""} ${it.section || ""} ${getSectionLabel(it.section)} ${ds}`.toLowerCase();
            return matcher(hay);
          });
        })
      : (Array.isArray(state.payload?.stories) ? state.payload.stories : []).filter((s) => {
          if (s.section !== "esg") return false;
          if (applyHideRead && isStoryRead(s.url, s.id)) return false;
          if (!matcher) return true;
          const hay =
            s._searchHay ||
            [
              s.title,
              s.summary,
              s.source,
              s.section,
              getSectionLabel(s.section),
              ...(s.esgDimensions || []),
              ...(s.impactCategories || []),
            ]
              .join(" ")
              .toLowerCase();
          return matcher(hay);
        });

    for (const item of pool) {
      const dims = inferClientEsgPillars(item);
      for (const d of dims) {
        if (Object.prototype.hasOwnProperty.call(counts, d)) {
          counts[d] += 1;
        }
      }
    }

    document.querySelectorAll("[data-esg-pillar]").forEach((btn) => {
      const p = btn.getAttribute("data-esg-pillar") || "all";
      btn.setAttribute("aria-pressed", p === state.esgPillar ? "true" : "false");
      if (p !== "all" && Object.prototype.hasOwnProperty.call(counts, p)) {
        const n = counts[p];
        btn.textContent = `${p} (${n})`;
        btn.classList.toggle("is-zero-count", n === 0);
      } else if (p === "all") {
        btn.textContent = "全部構面";
        btn.classList.remove("is-zero-count");
      }
    });
  }

  function syncTabPressedState() {
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      const t = btn.getAttribute("data-tab");
      btn.setAttribute("aria-pressed", t === state.tab ? "true" : "false");
    });
    syncEsgPillarButtons();
  }

  function updateMasthead(payload) {
    const dateNode = document.getElementById("masthead-date");
    const issueNode = document.getElementById("masthead-issue");
    const statsNode = document.getElementById("masthead-stats");
    document.title = "Kyle’s News｜現代商業、ESG 永續與深度時事新聞";
    const totalDays = payload?.archiveMeta?.totalDays || state.archive?.days?.length;
    if (issueNode && totalDays) {
      issueNode.textContent = `Vol. 1 · No. ${Math.max(1, Number(totalDays))}`;
    }
    if (dateNode) {
      const compactUpdated = formatCompactUpdated(payload.date || "", payload.updatedAt || "");
      dateNode.textContent = `${payload.date || ""} ${payload.weekday || ""}${compactUpdated ? ` · ${compactUpdated}` : ""}`;
    }
    updateFreshnessLabel();
    renderMarketSessionPills();
    updateSavedFilterButton();
    if (statsNode && payload.stats) {
      const rawN =
        payload.stats.rawFetched ||
        (Array.isArray(payload.sourcesStatus)
          ? payload.sourcesStatus.reduce((acc, s) => acc + Number(s.count || 0), 0)
          : payload.stats.articlesAnalysed);
      statsNode.textContent = `原始掃描 ${rawN} 篇 → 去重篩選 ${payload.stats.articlesAnalysed} 篇 → 本期收錄 ${payload.stats.passed} 則（>=${payload.threshold || 66} 分）`;
    }
    syncTabPressedState();
  }

  function renderColophon(payload) {
    const list = document.getElementById("source-status-list");
    if (!list || !Array.isArray(payload.sourcesStatus)) return;
    const detailsEl = document.getElementById("source-diagnostics-details");
    const hasErrorSource = payload.sourcesStatus.some((s) => !s.ok && s.status !== "idle" && Boolean(s.error));
    if (detailsEl) {
      if (hasErrorSource) detailsEl.setAttribute("open", "");
      else detailsEl.removeAttribute("open");
    }
    const key = `${payload.generatedAt || ""}|${payload.sourcesStatus.length}`;
    if (renderCache.colophonKey === key && list.childElementCount > 0) return;
    renderCache.colophonKey = key;
    list.innerHTML = payload.sourcesStatus
      .map((s) => {
        const statusLabel = s.ok
          ? `${s.count} 篇`
          : s.status === "idle" || !s.error
          ? "0 篇（近期無新稿）"
          : "連線異常";
        const rawSec = s.section || s.group || "";
        const secLabel = SECTION_LABELS[rawSec] || rawSec;
        return `<li class="source-status-item">${escapeHtml(s.name)}（${escapeHtml(secLabel)}）：${escapeHtml(statusLabel)}</li>`;
      })
      .join("");
  }

  function showEmptyState({ title, message, showArchiveJump = false } = {}) {
    const emptyState = document.getElementById("empty-state");
    if (!emptyState) return;
    setRegionVisible(emptyState, true);
    const h3 = emptyState.querySelector("h3");
    const p = emptyState.querySelector("p");
    if (h3) h3.textContent = title || "無符合條件之報導";
    if (p) p.textContent = message || "目前分類或檢索字詞下沒有相符的新聞，請重設篩選以瀏覽本期完整內容。";
    let actions = emptyState.querySelector(".empty-state__actions");
    const resetBtn = emptyState.querySelector("[data-reset-filters]");
    if (!actions) {
      actions = document.createElement("div");
      actions.className = "empty-state__actions";
      if (resetBtn) actions.appendChild(resetBtn);
      emptyState.appendChild(actions);
    }
    let jumpBtn = actions.querySelector("[data-search-in-archive]");
    const q = state.query.trim();
    if (showArchiveJump && q) {
      if (!jumpBtn) {
        jumpBtn = document.createElement("button");
        jumpBtn.type = "button";
        jumpBtn.className = "yutinghao-btn yutinghao-btn--secondary";
        jumpBtn.setAttribute("data-search-in-archive", "");
        actions.appendChild(jumpBtn);
      }
      jumpBtn.textContent = `在歷史歸檔搜尋「${q}」 →`;
      setRegionVisible(jumpBtn, true);
    } else if (jumpBtn) {
      setRegionVisible(jumpBtn, false);
    }

    let clearReadBtn = actions.querySelector("[data-clear-read]");
    if (state.hideRead && state.readUrls.size > 0 && !state.savedOnly) {
      if (!clearReadBtn) {
        clearReadBtn = document.createElement("button");
        clearReadBtn.type = "button";
        clearReadBtn.className = "yutinghao-btn yutinghao-btn--secondary";
        clearReadBtn.setAttribute("data-clear-read", "");
        clearReadBtn.textContent = "清除已讀";
        actions.appendChild(clearReadBtn);
      }
      setRegionVisible(clearReadBtn, true);
    } else if (clearReadBtn) {
      setRegionVisible(clearReadBtn, false);
    }
  }

  function syncTabVisibility() {
    const tab = state.tab;
    const allIds = [
      "front-ticker-section",
      "exec-briefing-section",
      "search-market-matches",
      "saved-banner",
      "all-markets-section",
      "yutinghao-section",
      "lead-section",
      "biz-section",
      "esg-section",
      "deep-section",
      "secondary-section",
      "pure-grid-section",
      "archive-section",
      "empty-state",
      "error-state",
    ];

    allIds.forEach((id) => {
      const el = document.getElementById(id);
      if (el) setRegionVisible(el, false);
    });

    const leadSec = document.getElementById("lead-section");
    if (leadSec) leadSec.classList.toggle("news-section--esg", tab === "esg" && !state.savedOnly);
    const pureSec = document.getElementById("pure-grid-section");
    if (pureSec) pureSec.classList.toggle("news-section--esg", tab === "esg" && !state.savedOnly);
    const esgToolbar = document.getElementById("esg-research-toolbar");
    if (esgToolbar) setRegionVisible(esgToolbar, tab === "esg" && !state.savedOnly);

    const marketsBtn = document.getElementById("toggle-markets-btn");
    if (marketsBtn) {
      setRegionVisible(marketsBtn, tab === "all" && !state.savedOnly);
      marketsBtn.setAttribute("aria-pressed", state.marketsCollapsed ? "true" : "false");
      marketsBtn.textContent = state.marketsCollapsed ? "展開行情" : "收合行情";
    }

    const searchInput = document.getElementById("news-search");
    if (searchInput) {
      const placeholders = {
        all: "搜尋新聞或代碼 ( / )",
        markets: "篩選名稱、代碼或市場",
        business_tech: "搜尋商業與科技報導",
        esg: "搜尋 ESG、淨零與環境報導",
        deep: "搜尋深度專題報導",
        archive: "搜尋歷日標題或來源",
      };
      searchInput.placeholder = placeholders[tab] || placeholders.all;
    }

    if (tab === "archive" && !state.savedOnly) {
      const archSec = document.getElementById("archive-section");
      if (archSec) setRegionVisible(archSec, true);
    }
  }

  function populateArchiveMonths() {
    const select = document.getElementById("archive-month-filter");
    if (!select) return;
    const indexMonths = Array.isArray(state.archiveIndex?.months)
      ? state.archiveIndex.months.map((m) => String(m.month || "")).filter((m) => /^\d{4}-\d{2}$/.test(m))
      : [];
    const days = Array.isArray(state.archive?.days) ? state.archive.days : [];
    const months = Array.from(
      new Set(
        indexMonths.length
          ? indexMonths
          : days.map((d) => String(d.date || "").slice(0, 7)).filter((m) => /^\d{4}-\d{2}$/.test(m))
      )
    ).sort((a, b) => (a < b ? 1 : -1));

    const options = ['<option value="all">全部月份</option>'].concat(
      months.map((m) => {
        const [yy, mm] = m.split("-");
        return `<option value="${escapeHtml(m)}">${escapeHtml(yy)} 年 ${escapeHtml(mm)} 月</option>`;
      })
    );
    select.innerHTML = options.join("");
    if (state.archiveMonth !== "all" && !months.includes(state.archiveMonth)) {
      state.archiveMonth = "all";
    }
    select.value = state.archiveMonth;
  }

  function renderArchive() {
    const container = document.getElementById("archive-container");
    const statsEl = document.getElementById("archive-stats");
    const expandBtn = document.getElementById("archive-expand-btn");
    if (!container) return;

    document.querySelectorAll("[data-archive-section]").forEach((btn) => {
      const sec = btn.getAttribute("data-archive-section");
      btn.setAttribute("aria-pressed", sec === state.archiveSection ? "true" : "false");
    });
    const archEsgBar = document.getElementById("archive-esg-toolbar");
    if (archEsgBar) {
      setRegionVisible(archEsgBar, state.archiveSection === "esg");
    }
    syncEsgPillarButtons();

    if (expandBtn) {
      expandBtn.textContent = state.archiveExpandAll ? "收合較早日期" : "展開全部日期";
    }

    if (state.archiveLoading) {
      if (statsEl) statsEl.textContent = "正在載入歷史新聞歸檔…";
      container.innerHTML = `<div class="archive-skeleton" aria-busy="true" aria-label="載入歷史新聞中">
        <div class="archive-skeleton__row"></div>
        <div class="archive-skeleton__row"></div>
        <div class="archive-skeleton__row"></div>
        <div class="archive-skeleton__row"></div>
      </div>`;
      return;
    }

    if (state.archiveError) {
      if (statsEl) statsEl.textContent = "歷史歸檔載入失敗";
      container.innerHTML = `<div class="state-banner">
        <h3>無法讀取歷日新聞歸檔</h3>
        <p>${escapeHtml(state.archiveError)}</p>
        <button type="button" class="yutinghao-btn" data-retry-archive>重新載入歷史歸檔</button>
      </div>`;
      return;
    }

    const activeArchPillar = state.archiveSection === "esg" ? state.esgPillar : "all";
    const hasUnloadedMonths = Boolean(
      state.archiveIndex?.months?.some((m) => !state.archiveMonthCache.has(m.month))
    );
    const hideReadSig = state.hideRead ? `hr:${state.readUrls.size}` : "hr:0";
    const archiveKey = `${state.archive?.updatedAt || state.archive?.days?.length || 0}|${state.archiveMonthCache.size}|${state.archiveShardLoading ? 1 : 0}|${state.archiveMonth}|${state.archiveSection}|${activeArchPillar}|${state.archiveExpandAll}|${hideReadSig}|${state.query.trim()}`;
    if (renderCache.archiveKey === archiveKey && container.childElementCount > 0) {
      applySavedAndReadClassesToDom();
      scheduleScrollUiSync();
      return;
    }

    const allDays = Array.isArray(state.archive?.days) ? state.archive.days : [];
    const loadedDaysCount = allDays.length;
    const loadedItemsCount = allDays.reduce((acc, d) => acc + (d.items?.length || 0), 0);
    const totalDays = state.archiveIndex?.totalDays || state.archive?.totalDays || loadedDaysCount;
    const totalItems = state.archiveIndex?.totalItems || state.archive?.totalItems || loadedItemsCount;
    const q = state.query.trim();
    const matcher = buildSearchMatcher(q);
    const filteredDays = [];
    let matchedItems = 0;

    for (const day of allDays) {
      const dateStr = String(day.date || "");
      if (state.archiveMonth !== "all" && !dateStr.startsWith(state.archiveMonth)) {
        continue;
      }
      const items = (Array.isArray(day.items) ? day.items : []).filter((it) => {
        if (state.archiveSection !== "all" && it.section !== state.archiveSection) {
          return false;
        }
        if (state.hideRead && isStoryRead(it.url, it.id || "")) {
          return false;
        }
        if (activeArchPillar !== "all" && !matchesEsgPillar(it, activeArchPillar)) {
          return false;
        }
        if (!matcher) return true;
        const hay =
          it._searchHay ||
          `${it.title || ""} ${it.outline || it.summary || ""} ${it.source || ""} ${it.section || ""} ${getSectionLabel(it.section)} ${dateStr}`.toLowerCase();
        return matcher(hay);
      });
      if (items.length > 0) {
        filteredDays.push({ ...day, items });
        matchedItems += items.length;
      }
    }

    if (statsEl) {
      const isFiltered = Boolean(q) || state.archiveMonth !== "all" || state.archiveSection !== "all" || activeArchPillar !== "all" || state.hideRead;
      if (state.archiveShardLoading) {
        statsEl.textContent = `正在載入較早月份…（已載入 ${loadedDaysCount} 天／歸檔累計 ${totalDays} 天・${totalItems} 則）`;
      } else if (isFiltered) {
        statsEl.textContent = hasUnloadedMonths && state.archiveMonth === "all"
          ? `篩選結果：共 ${filteredDays.length} 天、${matchedItems} 則（已載入 ${loadedDaysCount} 天／歸檔累計 ${totalDays} 天・${totalItems} 則）`
          : `篩選結果：共 ${filteredDays.length} 天、${matchedItems} 則新聞（歸檔累計 ${totalDays} 天・${totalItems} 則）`;
      } else if (hasUnloadedMonths) {
        statsEl.textContent = `已載入 ${loadedDaysCount} 天／歸檔累計 ${totalDays} 天・${totalItems} 則`;
      } else {
        statsEl.textContent = `永久歸檔累計 ${totalDays} 天・${totalItems} 則重點新聞`;
      }
    }

    const loadMoreBarHtml =
      hasUnloadedMonths && state.archiveMonth === "all"
        ? `<div class="archive-load-more">
            <button type="button" class="yutinghao-btn" data-load-older-months${state.archiveShardLoading ? " disabled" : ""}>${state.archiveShardLoading ? "載入較早月份中…" : "載入較早月份"}</button>
          </div>`
        : "";

    if (filteredDays.length === 0) {
      container.innerHTML = `<div class="state-banner">
        <h3>找不到符合條件的歷史新聞</h3>
        <p>目前搜尋字詞、構面或月份篩選條件下沒有相符紀錄，請清除篩選以瀏覽完整歷史列表。</p>
        <div class="empty-state__actions">
          <button type="button" class="yutinghao-btn" data-reset-archive>清除歷史篩選</button>
          ${state.hideRead && state.readUrls.size > 0 ? `<button type="button" class="yutinghao-btn yutinghao-btn--secondary" data-clear-read>清除已讀</button>` : ""}
          ${hasUnloadedMonths ? `<button type="button" class="yutinghao-btn yutinghao-btn--secondary" data-load-older-months${state.archiveShardLoading ? " disabled" : ""}>${state.archiveShardLoading ? "載入較早月份中…" : "載入較早月份"}</button>` : ""}
        </div>
      </div>`;
      renderCache.archiveKey = archiveKey;
      scheduleScrollUiSync();
      return;
    }

    const shouldOpenAll = Boolean(q) || state.archiveMonth !== "all" || activeArchPillar !== "all" || state.archiveExpandAll;
    container.innerHTML = filteredDays
      .map((day, idx) => {
        const isOpen = shouldOpenAll || idx < 10;
        const itemsHtml = day.items
          .map((it) => {
            const secKey = normalizeSectionKey(it.section);
            const secLabel = getSectionLabel(secKey);
            const saved = isStorySaved(it.url, it.id || "");
            const read = isStoryRead(it.url, it.id || "");
            const archPillarHtml = secKey === "esg" ? renderEsgPillars({ section: "esg", esgDimensions: inferClientEsgPillars(it) }) : "";
            const scoreBadge =
              Number(it.score) > 0
                ? `<span class="archive-item__score">重要性 ${escapeHtml(it.score)}</span><span aria-hidden="true">·</span>`
                : "";
            const uniqueMetrics = Array.isArray(it.metrics)
              ? Array.from(new Set(it.metrics.map((m) => String(m || "").trim()).filter(Boolean))).slice(0, 3)
              : [];
            const metricsHtml = uniqueMetrics.length
              ? `<ul class="archive-metrics" aria-label="關鍵量化指標">${uniqueMetrics
                  .map((m) => `<li class="archive-metric-chip">${escapeHtml(m)}</li>`)
                  .join("")}</ul>`
              : "";
            const outlineText = it.outline || it.summary || "";
            return `<li class="archive-item${read ? " is-read" : ""}" data-archive-url="${escapeHtml(it.url)}"${it.id ? ` data-archive-id="${escapeHtml(it.id)}"` : ""} data-section="${escapeHtml(secKey)}">
              <div class="archive-item__head">
                <h4 class="archive-item__title">
                  <a href="${escapeHtml(it.url)}" target="_blank" rel="noopener noreferrer" data-archive-link="${escapeHtml(it.url)}">${escapeHtml(it.title)}</a>
                </h4>
                <div class="archive-item__meta">
                  ${scoreBadge}
                  <span>${escapeHtml(it.source || "")}</span>
                  <span aria-hidden="true">·</span>
                  <span class="archive-item__section${secKey === "esg" ? " archive-item__section--esg" : ""}">${escapeHtml(secLabel)}</span>
                  <span class="story-actions">
                    <button type="button" class="cite-btn" data-copy-cite-archive="${escapeHtml(it.url)}" data-arch-date="${escapeHtml(day.date || "")}" aria-label="複製此篇歸檔報導引用格式" title="複製學術／筆記引用格式">引用</button>
                    <button type="button" class="bookmark-btn" data-bookmark-archive="${escapeHtml(it.url)}" data-arch-date="${escapeHtml(day.date || "")}" data-arch-score="${escapeHtml(it.score || "")}" data-arch-title="${escapeHtml(it.title)}" data-arch-source="${escapeHtml(it.source || "")}" data-arch-section="${escapeHtml(secKey)}" data-arch-outline="${escapeHtml(outlineText)}" aria-pressed="${saved ? "true" : "false"}" aria-label="${saved ? "取消收藏" : "收藏此篇歸檔報導"}" title="${saved ? "取消收藏" : "收藏此篇歸檔報導"}">${saved ? "★" : "☆"}</button>
                  </span>
                </div>
              </div>
              ${archPillarHtml}
              ${metricsHtml}
              <p class="archive-item__outline">${escapeHtml(outlineText)}</p>
            </li>`;
          })
          .join("");
        return `<details class="archive-day"${isOpen ? " open" : ""}>
          <summary class="archive-day__summary">
            <h3 class="archive-day__title">${escapeHtml(day.date)} ${escapeHtml(day.weekday || "")}</h3>
            <div class="archive-day__meta">
              <span>共 ${day.items.length} 則</span>
              <span class="archive-day__toggle" aria-hidden="true"></span>
            </div>
          </summary>
          <ul class="archive-list">${itemsHtml}</ul>
        </details>`;
      })
      .join("") + loadMoreBarHtml;
    renderCache.archiveKey = archiveKey;
    scheduleScrollUiSync();
  }

  function findArchiveItemByUrl(url) {
    const days = Array.isArray(state.archive?.days) ? state.archive.days : [];
    for (const day of days) {
      const hit = (Array.isArray(day.items) ? day.items : []).find((it) => it.url === url);
      if (hit) return { item: hit, date: day.date || "" };
    }
    return null;
  }

  function rebuildArchiveFromMonthCache() {
    const allDays = [];
    for (const days of state.archiveMonthCache.values()) {
      if (Array.isArray(days)) allDays.push(...days);
    }
    allDays.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    const totalDays = state.archiveIndex?.totalDays || allDays.length;
    const totalItems = state.archiveIndex?.totalItems || allDays.reduce((acc, d) => acc + (d.items?.length || 0), 0);
    state.archive = {
      schemaVersion: state.archiveIndex?.schemaVersion || 1,
      updatedAt: state.archiveIndex?.updatedAt || "",
      totalDays,
      totalItems,
      days: allDays,
    };
  }

  async function ensureArchiveMonthsLoaded(targetMonths, forceRefresh = false) {
    const indexMonths = Array.isArray(state.archiveIndex?.months) ? state.archiveIndex.months : [];
    if (!indexMonths.length) return;
    const wanted =
      targetMonths === "all"
        ? indexMonths.map((m) => m.month)
        : Array.isArray(targetMonths)
        ? targetMonths
        : [targetMonths];
    const missing = wanted.filter((m) => m && (forceRefresh || !state.archiveMonthCache.has(m)));
    if (!missing.length) return;
    await Promise.all(
      missing.map((mKey) => {
        if (!forceRefresh && archiveMonthInFlight.has(mKey)) {
          return archiveMonthInFlight.get(mKey);
        }
        const meta = indexMonths.find((x) => x.month === mKey);
        const fname = meta?.file || `${mKey}.json`;
        const url = forceRefresh ? `./archive/${fname}?t=${Date.now()}` : `./archive/${fname}`;
        const p = fetchJsonWithTimeout(url, { cache: "no-store", timeoutMs: 12000 })
          .then((shard) => {
            const days = Array.isArray(shard?.days) ? shard.days : [];
            prepareArchiveIndex({ days });
            state.archiveMonthCache.set(mKey, days);
            return days;
          })
          .finally(() => {
            if (archiveMonthInFlight.get(mKey) === p) {
              archiveMonthInFlight.delete(mKey);
            }
          });
        archiveMonthInFlight.set(mKey, p);
        return p;
      })
    );
    rebuildArchiveFromMonthCache();
    renderCache.archiveKey = "";
  }

  async function loadNeededArchiveMonths(targetMonths) {
    if (!state.archiveIndex) return;
    state.archiveShardLoading = true;
    renderCache.archiveKey = "";
    renderArchive();
    try {
      await ensureArchiveMonthsLoaded(targetMonths, false);
    } catch (err) {
      showSyncBanner(`歷史歸檔月份載入失敗（${err?.message || "連線異常"}），請稍後重試`, {
        tone: "warn",
        autoHideMs: 4200,
      });
    } finally {
      state.archiveShardLoading = false;
      renderCache.archiveKey = "";
      renderArchive();
    }
  }

  async function loadArchiveData(forceRefresh) {
    if (state.archive && !forceRefresh) {
      if (state.archiveIndex) {
        const needAll =
          Boolean(state.query.trim()) ||
          state.archiveExpandAll ||
          (state.archiveSection === "esg" && state.archiveMonth === "all");
        const target = needAll
          ? "all"
          : state.archiveMonth !== "all"
          ? [state.archiveMonth]
          : [state.archiveIndex.months?.[0]?.month].filter(Boolean);
        await loadNeededArchiveMonths(target);
      } else {
        renderArchive();
      }
      return;
    }
    if (archiveFetchPromise && !forceRefresh) {
      return archiveFetchPromise;
    }
    if (archiveFetchController) {
      archiveFetchController.abort();
    }
    archiveFetchController = new AbortController();
    const myController = archiveFetchController;
    state.archiveLoading = true;
    state.archiveError = "";
    renderCache.archiveKey = "";
    renderArchive();

    archiveFetchPromise = (async () => {
      try {
        const idxUrl = forceRefresh ? `./archive/index.json?t=${Date.now()}` : "./archive/index.json";
        const idxData = await fetchJsonWithTimeout(idxUrl, {
          cache: "no-store",
          timeoutMs: 8000,
          signal: myController.signal,
        });
        if (myController.signal.aborted) return;
        if (!idxData || !Array.isArray(idxData.months) || idxData.months.length === 0) {
          throw new Error("歸檔索引格式異常");
        }
        state.archiveIndex = idxData;
        if (forceRefresh) state.archiveMonthCache.clear();
        const needAll =
          Boolean(state.query.trim()) ||
          state.archiveExpandAll ||
          (state.archiveSection === "esg" && state.archiveMonth === "all");
        const initMonths = needAll
          ? "all"
          : state.archiveMonth !== "all"
          ? [state.archiveMonth]
          : [idxData.months[0].month];
        await ensureArchiveMonthsLoaded(initMonths, forceRefresh);
        if (myController.signal.aborted) return;
        state.archiveLoading = false;
        renderCache.archiveKey = "";
        populateArchiveMonths();
        if (state.payload) updateMasthead(state.payload);
        renderArchive();
      } catch (err) {
        if (err && err.name === "AbortError") return;
        state.archiveLoading = false;
        state.archiveError = `無法讀取歷史歸檔（${err?.message || "連線異常"}）。請稍後再試。`;
        renderCache.archiveKey = "";
        renderArchive();
      } finally {
        if (archiveFetchController === myController) {
          archiveFetchPromise = null;
        }
      }
    })();
    return archiveFetchPromise;
  }

  function setTab(targetTab) {
    state.tab = VALID_TABS.includes(targetTab) ? targetTab : "all";
    state.kbdStoryIndex = -1;
    syncUrlState();
    renderAll();
    if (state.tab === "archive" && !state.archiveLoading) {
      if (!state.archive) {
        loadArchiveData(false);
      } else if (state.archiveIndex) {
        const needAll =
          Boolean(state.query.trim()) ||
          state.archiveExpandAll ||
          (state.archiveSection === "esg" && state.archiveMonth === "all");
        if (needAll) {
          loadNeededArchiveMonths("all");
        } else if (state.archiveMonth !== "all" && !state.archiveMonthCache.has(state.archiveMonth)) {
          loadNeededArchiveMonths([state.archiveMonth]);
        }
      }
    }
  }

  function renderAll() {
    const payload = state.payload;
    if (!payload) {
      syncTabPressedState();
      syncTabVisibility();
      if (state.tab === "archive") renderArchive();
      scheduleScrollUiSync();
      return;
    }

    syncTabPressedState();
    syncTabVisibility();
    renderColophon(payload);

    if (state.savedOnly) {
      const savedBanner = document.getElementById("saved-banner");
      const allSavedEntries = Object.values(state.savedStories).sort((a, b) =>
        String(b.savedAt || "").localeCompare(String(a.savedAt || ""))
      );
      const qSaved = state.query.trim();
      const matcher = buildSearchMatcher(qSaved);
      const liveByUrl = new Map((payload.stories || []).map((s) => [s.url, s]));
      const savedEntries = matcher
        ? allSavedEntries.filter((item) => {
            const live = liveByUrl.get(item.url);
            const merged = live || item;
            const hay = [
              merged.title || "",
              merged.summary || merged.outline || "",
              merged.source || "",
              merged.section || "",
              getSectionLabel(normalizeSectionKey(merged.section)),
              item.date || "",
              ...inferClientEsgPillars(merged),
              ...(Array.isArray(item.metrics) ? item.metrics : []),
            ]
              .join(" ")
              .toLowerCase();
            return matcher(hay);
          })
        : allSavedEntries;

      if (savedBanner) {
        setRegionVisible(savedBanner, true);
        const countLabel = qSaved
          ? `符合 ${savedEntries.length}／共 ${allSavedEntries.length} 篇`
          : `共 ${allSavedEntries.length} 篇，本機離線保存`;
        savedBanner.innerHTML = `<span><strong>我的收藏清單</strong>（${countLabel}）</span>
          <div class="saved-banner__actions">
            ${
              savedEntries.length > 0
                ? `<button type="button" class="utility-btn" data-export-research="csv" data-export-scope="saved" title="匯出收藏清單為 UTF-8 CSV">↓ 匯出 CSV</button>
                   <button type="button" class="utility-btn" data-export-research="md" data-export-scope="saved" title="匯出收藏清單為 Markdown 論文筆記">↓ 匯出 Markdown</button>`
                : ""
            }
            ${state.readUrls.size > 0 ? `<button type="button" class="utility-btn" data-clear-read>清除已讀標記</button>` : ""}
            <button type="button" class="utility-btn" data-toggle-saved-view>返回正常檢視</button>
          </div>`;
      }
      const pureSection = document.getElementById("pure-grid-section");
      const pureHeading = document.getElementById("pure-grid-heading");
      const pureDesc = document.getElementById("pure-grid-desc");
      const pureContainer = document.getElementById("pure-grid-container");
      if (!allSavedEntries.length) {
        showEmptyState({
          title: "目前尚未收藏任何報導",
          message: "點擊任一新聞卡片右側的「☆」即可加入離線收藏，方便稍後細讀。",
          showArchiveJump: false,
        });
        scheduleScrollUiSync();
        return;
      }
      if (!savedEntries.length) {
        showEmptyState({
          title: "無符合檢索條件之收藏報導",
          message: `目前收藏清單中找不到符合「${qSaved}」的報導，可清除搜尋以顯示全部收藏。`,
          showArchiveJump: false,
        });
        scheduleScrollUiSync();
        return;
      }
      const savedKey = `saved|${payload.generatedAt || ""}|${state.savedVersion}|${qSaved}`;
      if (pureSection && pureContainer) {
        setRegionVisible(pureSection, true);
        if (pureHeading) pureHeading.textContent = "已收藏報導";
        if (pureDesc) pureDesc.textContent = "包含本期收藏與過往歷史歸檔收藏文章（支援上方檢索框即時篩選）";
        if (renderCache.pureGridKey !== savedKey) {
          pureContainer.innerHTML = savedEntries
            .map((item) => {
              const live = liveByUrl.get(item.url);
              if (live) return renderSecondaryCard(live, live.section, "saved");
              const secKey = normalizeSectionKey(item.section);
              const isRead = isStoryRead(item.url, item.id);
              const pillarHtml = secKey === "esg" ? renderEsgPillars({ section: "esg", esgDimensions: inferClientEsgPillars(item) }) : "";
              const metricsList = Array.isArray(item.metrics)
                ? Array.from(new Set(item.metrics.map((m) => String(m || "").trim()).filter(Boolean))).slice(0, 3)
                : [];
              const metricsHtml = metricsList.length
                ? `<ul class="archive-metrics" aria-label="關鍵量化指標">${metricsList
                    .map((m) => `<li class="archive-metric-chip">${escapeHtml(m)}</li>`)
                    .join("")}</ul>`
                : "";
              return `<article class="${getStoryCardClass(secKey, isRead)}" data-story-id="${escapeHtml(item.id || item.url)}" data-story-url="${escapeHtml(item.url)}" data-section="${escapeHtml(secKey)}">
                <h3 class="story-card__headline"><a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" data-story-link="${escapeHtml(item.id || item.url)}">${escapeHtml(item.title)}</a></h3>
                <div class="story-meta">
                  ${Number(item.score) > 0 ? `<span class="story-meta__item story-meta__score">重要性 ${escapeHtml(item.score)}</span>` : ""}
                  <span class="story-meta__item">${escapeHtml(item.source || "歷史歸檔")}</span>
                  <span class="story-meta__item">${escapeHtml(getSectionLabel(secKey))}</span>
                  ${item.date ? `<time class="story-meta__item" datetime="${escapeHtml(item.date)}">${escapeHtml(item.date)}</time>` : ""}
                  <span class="story-actions">
                    <button type="button" class="cite-btn" data-copy-cite-archive="${escapeHtml(item.url)}" data-arch-date="${escapeHtml(item.date || "")}" aria-label="複製引用格式" title="複製學術／筆記引用格式">引用</button>
                    <button type="button" class="bookmark-btn" data-bookmark-archive="${escapeHtml(item.url)}" aria-pressed="true" aria-label="取消收藏" title="取消收藏">★</button>
                  </span>
                </div>
                ${pillarHtml}
                ${metricsHtml}
                <p class="story-card__summary">${escapeHtml(item.outline || item.summary || "")}</p>
              </article>`;
            })
            .join("");
          renderCache.pureGridKey = savedKey;
          bindImageFallbacks();
        }
      }
      scheduleScrollUiSync();
      return;
    }

    if (state.hideRead && state.readUrls.size > 0 && state.tab !== "markets") {
      const savedBanner = document.getElementById("saved-banner");
      if (savedBanner) {
        setRegionVisible(savedBanner, true);
        savedBanner.innerHTML = `<span>已啟用「隱藏已讀」模式，僅呈現尚未閱讀之報導</span>
          <div class="saved-banner__actions">
            <button type="button" class="utility-btn" data-clear-read>清除已讀</button>
            <button type="button" class="utility-btn" data-toggle-hide-read>顯示全部</button>
          </div>`;
      }
    }

    if (state.tab === "archive") {
      renderArchive();
      return;
    }

    if (state.tab === "markets") {
      renderAllMarketsTab(payload);
      scheduleScrollUiSync();
      return;
    }

    const allStories = Array.isArray(payload.stories) ? payload.stories : [];
    const leadSection = document.getElementById("lead-section");
    const leadHeading = document.getElementById("lead-heading");
    const leadContainer = document.getElementById("lead-stories-container");
    const bizSection = document.getElementById("biz-section");
    const esgSection = document.getElementById("esg-section");
    const deepSection = document.getElementById("deep-section");
    const secondarySection = document.getElementById("secondary-section");
    const bizContainer = document.getElementById("biz-stories-container");
    const esgContainer = document.getElementById("esg-stories-container");
    const deepContainer = document.getElementById("deep-stories-container");
    const pureSection = document.getElementById("pure-grid-section");
    const pureHeading = document.getElementById("pure-grid-heading");
    const pureDesc = document.getElementById("pure-grid-desc");
    const pureContainer = document.getElementById("pure-grid-container");
    const hideReadSig = state.hideRead ? `hr:${state.readUrls.size}` : "hr:0";

    // 純商業與科技新聞分頁（不含任何數據列、財經皓角、ESG 與深度專題）
    if (state.tab === "business_tech") {
      const filtered = filterStories(allStories, "business_tech");
      if (filtered.length === 0) {
        showEmptyState({
          title: state.hideRead ? "商業與科技報導已全數讀完" : "無符合條件之商業與科技報導",
          message: state.hideRead
            ? "目前商業與科技分區報導皆已標記為已讀，可清除已讀或關閉隱藏已讀模式。"
            : "目前檢索字詞下沒有相符的商業與科技報導，可重設篩選或前往歷史歸檔搜尋。",
          showArchiveJump: !state.hideRead,
        });
        scheduleScrollUiSync();
        return;
      }
      const leads = filtered.slice(0, 2);
      const rest = filtered.slice(2);
      const bizTabKey = `tab:business_tech|${payload.generatedAt || ""}|${hideReadSig}|${state.query.trim()}`;
      if (leadSection && leadContainer) {
        setRegionVisible(leadSection, true);
        if (leadHeading) leadHeading.textContent = "商業與科技焦點頭條";
        if (renderCache.pureGridKey !== bizTabKey) {
          leadContainer.innerHTML = leads.map((s, i) => renderLeadStory(s, i, "bizlead")).join("");
        }
      }
      if (rest.length > 0 && pureSection && pureContainer) {
        setRegionVisible(pureSection, true);
        if (pureHeading) pureHeading.textContent = "商業與科技供應鏈報導";
        if (pureDesc) pureDesc.textContent = "財報動態、資本支出、算力基建與總經定價";
        if (renderCache.pureGridKey !== bizTabKey) {
          pureContainer.innerHTML = rest.map((s) => renderSecondaryCard(s, "business_tech", "pure")).join("");
        }
      }
      if (renderCache.pureGridKey !== bizTabKey) {
        renderCache.pureGridKey = bizTabKey;
        renderCache.frontStoriesKey = "";
        bindImageFallbacks();
      } else {
        applySavedAndReadClassesToDom();
      }
      scheduleScrollUiSync();
      return;
    }

    // 純 ESG 與環境分頁（不含任何數據列、財經皓角、商業與深度專題；附學術四大構面快篩與論文研究匯出）
    if (state.tab === "esg") {
      const esgToolbar = document.getElementById("esg-research-toolbar");
      if (esgToolbar) setRegionVisible(esgToolbar, true);
      syncEsgPillarButtons();
      const filtered = filterStories(allStories, "esg");
      const esgTabKey = `tab:esg|${payload.generatedAt || ""}|${state.esgPillar}|${hideReadSig}|${state.query.trim()}`;
      if (pureSection && pureContainer) {
        setRegionVisible(pureSection, true);
        if (pureHeading) pureHeading.textContent = "ESG 與環境永續";
        if (pureDesc) pureDesc.textContent = "氣候風險、碳費與 CBAM、能源轉型、供應鏈人權與永續揭露（IFRS S1/S2）";
        if (filtered.length === 0) {
          const pillarLabel = state.esgPillar !== "all" ? `「${state.esgPillar}」` : "目前篩選條件";
          pureContainer.innerHTML = `<div class="state-banner pure-grid-empty">
            <h3>本期暫無符合${escapeHtml(pillarLabel)}之當日 ESG 報導</h3>
            <p>可切換回全部構面檢視本期完整永續新聞，或一鍵前往歷日永久歸檔跨期檢索該構面報導。</p>
            <div class="empty-state__actions">
              ${
                state.esgPillar !== "all" || state.query.trim()
                  ? `<button type="button" class="yutinghao-btn" data-reset-esg-pillar>顯示全部構面</button>`
                  : ""
              }
              ${state.hideRead && state.readUrls.size > 0 ? `<button type="button" class="yutinghao-btn yutinghao-btn--secondary" data-clear-read>清除已讀</button>` : ""}
              <button type="button" class="yutinghao-btn yutinghao-btn--secondary" data-jump-archive-esg>前往歷史歸檔檢索此構面 →</button>
            </div>
          </div>`;
          renderCache.pureGridKey = `${esgTabKey}|empty`;
          scheduleScrollUiSync();
          return;
        }
        if (renderCache.pureGridKey !== esgTabKey) {
          pureContainer.innerHTML = filtered.map((s) => renderSecondaryCard(s, "esg", "pure")).join("");
          renderCache.pureGridKey = esgTabKey;
          bindImageFallbacks();
        } else {
          applySavedAndReadClassesToDom();
        }
      }
      scheduleScrollUiSync();
      return;
    }

    // 純深度專題分頁（不含任何數據列、財經皓角、商業與 ESG）
    if (state.tab === "deep") {
      const filtered = filterStories(allStories, "deep");
      if (filtered.length === 0) {
        showEmptyState({
          title: state.hideRead ? "深度專題報導已全數讀完" : "無符合條件之深度專題",
          message: state.hideRead
            ? "目前深度專題報導皆已標記為已讀，可清除已讀或關閉隱藏已讀模式。"
            : "目前檢索字詞下沒有相符的深度專題報導，可重設篩選或前往歷史歸檔搜尋。",
          showArchiveJump: !state.hideRead,
        });
        scheduleScrollUiSync();
        return;
      }
      const deepTabKey = `tab:deep|${payload.generatedAt || ""}|${hideReadSig}|${state.query.trim()}`;
      if (pureSection && pureContainer) {
        setRegionVisible(pureSection, true);
        if (pureHeading) pureHeading.textContent = "深度專題與公共議題";
        if (pureDesc) pureDesc.textContent = "產業結構轉型、能源政策、地緣政經與深度調查報導";
        if (renderCache.pureGridKey !== deepTabKey) {
          pureContainer.innerHTML = filtered.map((s) => renderSecondaryCard(s, "deep", "pure")).join("");
          renderCache.pureGridKey = deepTabKey;
          bindImageFallbacks();
        } else {
          applySavedAndReadClassesToDom();
        }
      }
      scheduleScrollUiSync();
      return;
    }

    // 全部總覽（單列精簡快覽報價帶 → 30 秒今日速讀 → 今日焦點頭條 → 財經皓角 → 商業與科技 → ESG 與環境 → 深度專題）
    renderFrontTicker(payload, state.focusMarket);
    renderExecBriefing(payload);

    const q = state.query.trim();
    const filtered = filterStories(allStories, null);
    const marketHitsCount = renderSearchMarketMatches(payload, filtered.length);
    const ytSec = document.getElementById("yutinghao-section");
    if (ytSec) setRegionVisible(ytSec, !q);
    if (!q) renderYutinghaoBriefing(payload);

    if (filtered.length === 0) {
      if (marketHitsCount === 0) {
        showEmptyState({
          title: state.hideRead ? "本期所有頭條皆已讀完" : "無符合條件之報導",
          message: state.hideRead
            ? "本期報導均已閱讀，可點擊「清除已讀」或關閉「隱藏已讀」重新瀏覽。"
            : "目前分類或檢索字詞下沒有相符的新聞，請重設篩選或改由歷史歸檔檢索。",
          showArchiveJump: !state.hideRead,
        });
      }
      scheduleScrollUiSync();
      return;
    }

    const leads = filtered.slice(0, 2);
    const leadIds = new Set(leads.map((s) => s.id));
    const rest = filtered.filter((s) => !leadIds.has(s.id));

    const bizStories = rest.filter((s) => s.section === "business_tech");
    const esgRest = rest.filter((s) => s.section === "esg");
    const esgStories = esgRest.length > 0 || q ? esgRest : filtered.filter((s) => s.section === "esg");
    const deepRest = rest.filter((s) => s.section === "deep");
    const deepStories = deepRest.length > 0 || q ? deepRest : filtered.filter((s) => s.section === "deep");

    const frontStoriesKey = `tab:all|${payload.generatedAt || ""}|${hideReadSig}|${q}`;
    const needsDomRender = renderCache.frontStoriesKey !== frontStoriesKey;

    if (leadSection && leadContainer) {
      setRegionVisible(leadSection, true);
      if (leadHeading) leadHeading.textContent = "今日焦點頭條";
      if (needsDomRender) {
        leadContainer.innerHTML = leads.map((s, i) => renderLeadStory(s, i, "lead")).join("");
      }
    }

    const hasStackedContract = Boolean(bizSection || esgSection || deepSection);
    if (hasStackedContract) {
      if (bizSection) {
        setRegionVisible(bizSection, bizStories.length > 0);
        if (needsDomRender && bizContainer) {
          bizContainer.innerHTML = bizStories.map((s) => renderSecondaryCard(s, "business_tech", "front")).join("");
        }
      }
      if (esgSection) {
        setRegionVisible(esgSection, esgStories.length > 0);
        if (needsDomRender && esgContainer) {
          esgContainer.innerHTML = esgStories.map((s) => renderSecondaryCard(s, "esg", "front")).join("");
        }
      }
      if (deepSection) {
        setRegionVisible(deepSection, deepStories.length > 0);
        if (needsDomRender && deepContainer) {
          deepContainer.innerHTML = deepStories.map((s) => renderSecondaryCard(s, "deep", "front")).join("");
        }
      }
    } else if (secondarySection) {
      // 向下相容舊版雙欄 HTML（重跑 fetch_news.py 重建 index.html 前之平穩降級）
      setRegionVisible(secondarySection, bizStories.length > 0 || deepStories.length > 0);
      if (needsDomRender) {
        if (bizContainer) {
          bizContainer.innerHTML = bizStories.length
            ? bizStories.map((s) => renderSecondaryCard(s, "business_tech", "front")).join("")
            : `<div class="state-banner"><h3>商業與科技供應鏈新聞已列於上方雙頭條</h3><p>目前篩選條件下的高分商業與科技報導已於「今日焦點頭條」完整展開。</p></div>`;
        }
        if (deepContainer) {
          deepContainer.innerHTML = deepStories.length
            ? deepStories.map((s) => renderSecondaryCard(s, "deep", "front")).join("")
            : `<div class="state-banner"><h3>無符合篩選條件之深度專題</h3><p>請清除檢索字詞以瀏覽本期完整深度專題。</p></div>`;
        }
      }
    }

    if (needsDomRender) {
      renderCache.frontStoriesKey = frontStoriesKey;
      renderCache.pureGridKey = "";
      bindImageFallbacks();
    } else {
      applySavedAndReadClassesToDom();
    }
    scheduleScrollUiSync();
  }

  function handleBrokenImage(img) {
    if (!img || img.tagName !== "IMG") return;
    const leadSid = img.getAttribute("data-fallback-story");
    if (leadSid) {
      const story = (state.payload?.stories || []).find((s) => s.id === leadSid);
      const fig = img.closest("figure");
      if (fig && story) {
        fig.outerHTML = renderFactLedgerFigure(story);
        return;
      }
    }
    const split = img.closest(".story-card__body-split");
    const fig = img.closest("figure");
    if (fig) fig.remove();
    else img.remove();
    if (split) split.classList.remove("story-card__body-split");
  }

  function bindImageFallbacks() {
    document.querySelectorAll("img[data-fallback-story], img[data-fallback-thumb]").forEach((img) => {
      if (img.complete && img.naturalWidth === 0) {
        handleBrokenImage(img);
        return;
      }
      img.addEventListener("error", () => handleBrokenImage(img), { once: true });
    });
  }

  function syncUrlState() {
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("view");
      url.searchParams.delete("section");
      url.searchParams.delete("story");
      if (state.tab && state.tab !== "all") {
        url.searchParams.set("tab", state.tab);
      } else {
        url.searchParams.delete("tab");
      }
      if (state.tab === "markets" && state.marketScope && state.marketScope !== "all") {
        url.searchParams.set("scope", state.marketScope);
      } else {
        url.searchParams.delete("scope");
      }
      if (state.tab === "markets" && state.marketScope !== "macro" && state.heatmapPinned && state.heatmapSource) {
        url.searchParams.set("heatmap", state.heatmapSource);
      } else {
        url.searchParams.delete("heatmap");
      }
      if (state.archiveMonth && state.archiveMonth !== "all") {
        url.searchParams.set("month", state.archiveMonth);
      } else {
        url.searchParams.delete("month");
      }
      if (state.tab === "archive" && state.archiveSection && state.archiveSection !== "all") {
        url.searchParams.set("archSec", state.archiveSection);
      } else {
        url.searchParams.delete("archSec");
      }
      if (
        (state.tab === "esg" || (state.tab === "archive" && state.archiveSection === "esg")) &&
        state.esgPillar &&
        state.esgPillar !== "all"
      ) {
        url.searchParams.set("pillar", state.esgPillar);
      } else {
        url.searchParams.delete("pillar");
      }
      if (state.query.trim()) {
        url.searchParams.set("q", state.query.trim());
      } else {
        url.searchParams.delete("q");
      }
      window.history.replaceState({}, "", url.toString());
    } catch (_err) {
      // file:// 環境下忽略 history API 限制
    }
  }

  function readUrlState() {
    try {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get("tab");
      if (tabParam && VALID_TABS.includes(tabParam)) {
        state.tab = tabParam;
      } else if (params.get("view") === "archive") {
        state.tab = "archive";
      } else {
        const sec = params.get("section");
        if (sec && ["markets", "business_tech", "esg", "deep"].includes(sec)) {
          state.tab = sec;
        }
      }
      const scopeParam = params.get("scope");
      if (scopeParam && ["all", "tw", "us", "macro"].includes(scopeParam)) {
        state.marketScope = scopeParam;
        if (scopeParam === "tw") state.heatmapSource = "tw_stocks";
        else if (scopeParam === "us") state.heatmapSource = "AllUSA";
      }
      const heatmapParam = params.get("heatmap");
      if (heatmapParam && ["tw_stocks", "tw_etf", "AllUSA", "SPX500", "NASDAQ100"].includes(heatmapParam)) {
        state.heatmapSource = heatmapParam;
        state.heatmapPinned = true;
      }
      const m = params.get("month");
      if (m && /^\d{4}-\d{2}$/.test(m)) {
        state.archiveMonth = m;
      }
      const archSec = params.get("archSec");
      if (archSec && ["all", "business_tech", "esg", "deep"].includes(archSec)) {
        state.archiveSection = archSec;
      }
      const pillar = params.get("pillar");
      if (pillar && VALID_ESG_PILLARS.includes(pillar)) {
        state.esgPillar = pillar;
      }
      const q = params.get("q");
      if (q) {
        state.query = q;
        const input = document.getElementById("news-search");
        if (input) input.value = q;
      }
      const storyParam = params.get("story");
      if (storyParam && /^[A-Za-z0-9_-]{1,64}$/.test(storyParam.trim())) {
        state.targetStoryId = storyParam.trim();
        if (!tabParam && !params.get("view") && !params.get("section")) {
          state.tab = "all";
        }
      }
    } catch (_err) {
      // ignore
    }
  }

  function parseCnbcNum(raw) {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).replace(/[,%+\s]/g, "").trim();
    if (!s || s === "-" || s === "--" || s.toUpperCase() === "UNCH" || s.toUpperCase() === "N/A") {
      return null;
    }
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function parseMktCap(raw) {
    if (!raw) return null;
    let s = String(raw).replace(/[,$\s]/g, "").toUpperCase();
    let mult = 1;
    if (s.endsWith("T")) {
      mult = 1e12;
      s = s.slice(0, -1);
    } else if (s.endsWith("B")) {
      mult = 1e9;
      s = s.slice(0, -1);
    } else if (s.endsWith("M")) {
      mult = 1e6;
      s = s.slice(0, -1);
    } else if (s.endsWith("K")) {
      mult = 1e3;
      s = s.slice(0, -1);
    }
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n * mult : null;
  }

  function collectAllMarketItemRefs() {
    const refs = [];
    const seen = new Set();
    const pushList = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const it of arr) {
        if (it && typeof it === "object" && !seen.has(it)) {
          seen.add(it);
          refs.push(it);
        }
      }
    };
    const p = state.payload;
    if (p) {
      pushList(p.macro_indicators);
      pushList(p.macro?.items);
      pushList(p.macro?.macro_indicators);
      if (Array.isArray(p.macro?.categories)) {
        for (const c of p.macro.categories) pushList(c.items);
      }
      pushList(p.market_focus);
      const edMaps = [p.edition_markets, p.macro?.edition_markets, state.editionMarketsCache];
      for (const em of edMaps) {
        if (!em || typeof em !== "object") continue;
        for (const grp of Object.values(em)) {
          if (!grp || typeof grp !== "object") continue;
          pushList(grp.items);
          pushList(grp.indices);
          pushList(grp.stocks);
          pushList(grp.featuredItems);
          if (Array.isArray(grp.categories)) {
            for (const c of grp.categories) pushList(c.items);
          }
        }
      }
    }
    return refs;
  }

  function refreshMarketsDomInPlace() {
    const p = state.payload;
    if (!p) return;
    if (state.tab === "all") {
      renderFrontTicker(p, state.focusMarket);
      if (state.query.trim()) {
        const filtered = filterStories(Array.isArray(p.stories) ? p.stories : [], null);
        renderSearchMarketMatches(p, filtered.length);
      }
    } else if (state.tab === "markets") {
      const tipEl = document.getElementById("treemap-tooltip");
      if (tipEl && !tipEl.hidden) setRegionVisible(tipEl, false);

      const statusEl = document.querySelector("[data-live-quote-status]");
      if (statusEl) statusEl.textContent = getLiveSyncText();

      const { boards, twData } = getBoardsForScope(p, state.marketScope);
      const treemapBox = document.querySelector("[data-treemap-container]");
      if (treemapBox && !state.heatmapCollapsed) {
        if (state.heatmapSource === "tw_stocks") {
          treemapBox.innerHTML = renderSectorTreemapHeatmap(twData, "tw", "stocks");
        } else if (state.heatmapSource === "tw_etf") {
          treemapBox.innerHTML = renderSectorTreemapHeatmap(twData, "tw", "etf");
        }
      }

      const boardsBox = document.querySelector("[data-markets-boards-container]");
      if (boardsBox) {
        boardsBox.innerHTML = renderMarketBoardsHtml(boards).html;
      }
      renderCache.marketsKey = `${p.generatedAt || ""}|${state.lastQuoteSyncAt?.getTime() || 0}|${state.marketScope}|${state.heatmapSource}|${state.heatmapCollapsed}|${getEffectiveTheme()}|${state.query.trim()}`;
    }
  }

  async function refreshLiveMarketQuotes({ silent = false } = {}) {
    if (state.quoteSyncInFlight || !state.payload) return false;
    const refs = collectAllMarketItemRefs();
    const syms = Array.from(new Set(refs.map((it) => it.cnbcSymbol).filter(Boolean)));
    if (!syms.length) return false;

    const quoteBtn = document.querySelector("[data-refresh-quotes]");
    if (!silent && quoteBtn) {
      quoteBtn.disabled = true;
      quoteBtn.textContent = "同步中…";
    }

    state.quoteSyncInFlight = true;
    try {
      const chunks = [];
      for (let i = 0; i < syms.length; i += 28) {
        chunks.push(syms.slice(i, i + 28));
      }

      const quoteMap = new Map();
      await Promise.all(
        chunks.map(async (chunk) => {
          const url =
            `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol` +
            `?symbols=${encodeURIComponent(chunk.join("|"))}` +
            `&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&events=1&_=${Date.now()}`;
          try {
            const json = await fetchJsonWithTimeout(url, { cache: "no-store", timeoutMs: 8000 });
            const rawList = json?.FormattedQuoteResult?.FormattedQuote;
            const arr = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
            for (const q of arr) {
              if (q && q.symbol) quoteMap.set(q.symbol, q);
            }
          } catch (_chunkErr) {
            // 單批超時不影響其他批次完成
          }
        })
      );

      let updatedAny = false;
      const changedDirections = new Map();
      for (const it of refs) {
        if (!it.cnbcSymbol || !quoteMap.has(it.cnbcSymbol)) continue;
        const q = quoteMap.get(it.cnbcSymbol);
        const val = parseCnbcNum(q.last);
        if (val === null || val <= 0) continue;

        const rawDt = String(q.last_time || "");
        const qAsOf = /^\d{4}-\d{2}-\d{2}/.test(rawDt) ? rawDt.slice(0, 10) : "";
        if (it.asOf && qAsOf && qAsOf < it.asOf) {
          continue;
        }

        const isUnch = String(q.change || "").trim().toUpperCase() === "UNCH";
        const prev = parseCnbcNum(q.previous_day_closing);
        let chg = parseCnbcNum(q.change);
        let pct = parseCnbcNum(q.change_pct);
        if (chg === null && prev) chg = Number((val - prev).toFixed(4));
        if (it.unit === "%" && chg !== null) {
          const prevYield = val - chg;
          pct = prevYield > 0 ? Number(((chg / prevYield) * 100).toFixed(2)) : 0;
        } else if (pct === null && prev && chg !== null) {
          pct = Number(((chg / prev) * 100).toFixed(2));
        }

        const keepHolidayDelta =
          isUnch && (!qAsOf || qAsOf === it.asOf) && Math.abs(Number(it.change || 0)) > 1e-6;

        const oldVal = Number(it.value);
        const nextVal = Number(val.toFixed(4));
        if (Number.isFinite(oldVal) && Math.abs(nextVal - oldVal) > 1e-6 && it.id) {
          changedDirections.set(it.id, nextVal > oldVal ? "up" : "down");
        }
        it.value = nextVal;
        if (!keepHolidayDelta && chg !== null) {
          it.change = Number(chg.toFixed(4));
          it.changePct = Number((pct ?? 0).toFixed(2));
        }
        if (qAsOf) it.asOf = qAsOf;
        if (q.mktcapView) {
          it.mktcapView = String(q.mktcapView).trim();
          const parsedMc = parseMktCap(q.mktcapView);
          if (parsedMc) it.marketCap = parsedMc;
        }
        const vol = parseCnbcNum(q.volume);
        if (vol !== null) it.volume = vol;

        if (Array.isArray(it.history) && it.history.length > 0) {
          const lastPt = Number(it.history[it.history.length - 1]);
          if (Math.abs(lastPt - it.value) > 1e-6) {
            it.history[it.history.length - 1] = it.value;
          }
        }
        updatedAny = true;
      }

      if (updatedAny) {
        state.lastQuoteSyncAt = new Date();
        renderCache.frontTickerKey = "";
        renderCache.marketsKey = "";
        refreshMarketsDomInPlace();
        if (changedDirections.size > 0) {
          changedDirections.forEach((dir, qid) => {
            document.querySelectorAll(`[data-quote-id="${CSS.escape(qid)}"]`).forEach((node) => {
              node.classList.remove("tick-flash-up", "tick-flash-down");
              void node.offsetWidth;
              node.classList.add(dir === "up" ? "tick-flash-up" : "tick-flash-down");
              setTimeout(() => node.classList.remove("tick-flash-up", "tick-flash-down"), 820);
            });
          });
        }
      }
      if (!silent && quoteBtn) {
        quoteBtn.textContent = updatedAny ? "✓ 已同步" : "↻ 報價未更新";
        setTimeout(() => {
          const b = document.querySelector("[data-refresh-quotes]");
          if (b) {
            b.textContent = "↻ 即時報價";
            b.disabled = false;
          }
        }, 1600);
      }
      return updatedAny;
    } catch (_err) {
      if (!silent && quoteBtn) {
        quoteBtn.textContent = "↻ 重試報價";
        quoteBtn.disabled = false;
      }
      return false;
    } finally {
      state.quoteSyncInFlight = false;
    }
  }

  let syncBannerHideTimer = null;

  function showSyncBanner(message, { tone = "info", autoHideMs = 0 } = {}) {
    const el = document.getElementById("sync-banner");
    if (!el) return;
    if (syncBannerHideTimer) {
      clearTimeout(syncBannerHideTimer);
      syncBannerHideTimer = null;
    }
    el.setAttribute("data-tone", tone);
    el.textContent = message;
    setRegionVisible(el, true);
    if (autoHideMs > 0) {
      syncBannerHideTimer = setTimeout(() => {
        setRegionVisible(el, false);
      }, autoHideMs);
    }
  }

  function pollForFreshCloudNews(prevGeneratedAt) {
    if (state.cloudRefreshPolling) return;
    if (pollTimeoutId) {
      clearTimeout(pollTimeoutId);
      pollTimeoutId = null;
    }
    state.cloudRefreshPolling = true;
    let attempts = 0;
    const maxAttempts = 15;

    const tick = async () => {
      attempts += 1;
      try {
        const fresh = await fetchJsonWithTimeout(`./daily_news.json?t=${Date.now()}`, {
          cache: "no-store",
          timeoutMs: 10000,
        });
        if (fresh && fresh.generatedAt && fresh.generatedAt !== prevGeneratedAt) {
          preparePayloadIndex(fresh);
          state.payload = fresh;
          state.lastCheckedAt = Date.now();
          state.cloudRefreshPolling = false;
          pollTimeoutId = null;
          updateMasthead(fresh);
          renderAll();
          await refreshLiveMarketQuotes({ silent: true });
          showSyncBanner("✓ 雲端最新新聞與即時報價已自動換上", { tone: "info", autoHideMs: 4500 });
          return;
        }
      } catch (_err) {
        // continue polling
      }
      if (attempts >= maxAttempts) {
        state.cloudRefreshPolling = false;
        pollTimeoutId = null;
        showSyncBanner("雲端排程仍在部署中，稍後將自動同步最新新聞", { tone: "info", autoHideMs: 4000 });
        return;
      }
      pollTimeoutId = setTimeout(tick, 10 * 1000);
    };

    pollTimeoutId = setTimeout(tick, 12 * 1000);
  }

  async function triggerCloudNewsRefresh({ manual = false } = {}) {
    if (window.location.protocol === "file:") return { res: null, bannerShown: false };
    const prevGeneratedAt = state.payload?.generatedAt || "";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const resp = await fetch(CLOUD_REFRESH_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: manual ? "manual" : "stale" }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        if (manual) {
          showSyncBanner("已同步即時報價；雲端新聞服務暫時繁忙，稍後將自動更新", { tone: "warn", autoHideMs: 4000 });
          return { res: null, bannerShown: true };
        }
        return { res: null, bannerShown: false };
      }
      const res = await resp.json();
      let bannerShown = false;
      if (res.status === "triggered" || res.status === "running") {
        showSyncBanner(res.message || "正在雲端重新抓取最新新聞（約 50 秒完成後自動換上），報價已同步最新…");
        pollForFreshCloudNews(prevGeneratedAt);
        bannerShown = true;
      } else if (res.status === "cooldown" && manual) {
        const mins = res.retryAfterSec ? Math.max(1, Math.ceil(Number(res.retryAfterSec) / 60)) : 0;
        const msg =
          res.message ||
          (mins > 0
            ? `新聞甫於近期更新完成（約 ${mins} 分鐘後可再次手動觸發），已同步最新即時報價`
            : "新聞甫於近期更新完成，已同步最新即時報價");
        showSyncBanner(msg, { autoHideMs: 4000 });
        bannerShown = true;
      }
      return { res, bannerShown };
    } catch (_err) {
      if (manual) {
        showSyncBanner("已同步最新即時報價（雲端新聞連線逾時，稍後可再試）", { tone: "warn", autoHideMs: 3800 });
        return { res: null, bannerShown: true };
      }
      return { res: null, bannerShown: false };
    } finally {
      clearTimeout(timer);
    }
  }

  async function refreshLatestNews({ silent = false, triggerCloud = false } = {}) {
    const btn = document.getElementById("refresh-news-btn");
    if (!silent && btn) {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.textContent = "同步中…";
    }
    if (newsFetchController) {
      newsFetchController.abort();
    }
    newsFetchController = new AbortController();
    const myController = newsFetchController;
    try {
      const { data: fresh, fromOfflineCache } = await fetchJsonWithMeta(`./daily_news.json?t=${Date.now()}`, {
        cache: "no-store",
        timeoutMs: 10000,
        signal: myController.signal,
      });
      if (myController.signal.aborted) return;
      const changed = !state.payload || fresh.generatedAt !== state.payload.generatedAt;
      preparePayloadIndex(fresh);
      state.payload = fresh;
      state.lastCheckedAt = Date.now();
      if (!silent && (state.tab === "archive" || state.archive)) {
        await loadArchiveData(true);
      }
      if (changed) {
        updateMasthead(fresh);
      }
      if (!silent || changed) {
        renderAll();
      }
      if (fromOfflineCache) {
        showSyncBanner("目前檢視離線快取，恢復連線後將自動同步最新資料", { tone: "info" });
      }
      await refreshLiveMarketQuotes({ silent: true });
      const twC = getClockInTz("Asia/Taipei");
      const usC = getClockInTz("America/New_York");
      const twOpenNow = !twC.isWeekend && twC.mins >= 9 * 60 && twC.mins <= 13 * 60 + 30;
      const usOpenNow = !usC.isWeekend && usC.mins >= 9 * 60 + 30 && usC.mins < 16 * 60;
      if (triggerCloud) {
        const { bannerShown } = await triggerCloudNewsRefresh({ manual: !silent });
        // 絕不覆寫手動刷新冷卻、觸發中或錯誤提示訊息
        if (!silent && !bannerShown && !fromOfflineCache && !twOpenNow && !usOpenNow) {
          const allItems = getAllMarketItems(state.payload);
          const latestAsOf =
            allItems
              .map((x) => String(x.asOf || ""))
              .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s))
              .sort()
              .pop() || "";
          const md = latestAsOf ? `${latestAsOf.slice(5, 7)}/${latestAsOf.slice(8, 10)}` : "前次";
          const isTwPreOpen = !twC.isWeekend && twC.mins < 9 * 60;
          const closedMsg = isTwPreOpen
            ? `台股開盤前・前日收盤（${md}），報價維持最近交易日收盤價`
            : `目前台美股休市中，報價維持最近交易日（${md}）收盤價`;
          showSyncBanner(closedMsg, { tone: "info", autoHideMs: 4200 });
        }
      }
      if (!silent && btn) {
        const hhmm = formatSyncClock(state.lastQuoteSyncAt || new Date()).slice(0, 5);
        btn.textContent = `✓ 已同步 ${hhmm}`;
        setTimeout(() => {
          btn.textContent = "↻ 更新";
          btn.disabled = false;
        }, 1800);
      }
    } catch (err) {
      if (err && err.name === "AbortError") {
        if (!silent && btn) {
          btn.textContent = "↻ 更新";
          btn.disabled = false;
        }
        return;
      }
      if (!silent && btn) {
        btn.textContent = "↻ 重試";
        btn.disabled = false;
      }
    }
  }

  function buildResearchExportRecords(scope) {
    const payload = state.payload;
    const todayStr = payload?.date || new Date().toISOString().slice(0, 10);
    if (scope === "esg") {
      const allStories = Array.isArray(payload?.stories) ? payload.stories : [];
      return filterStories(allStories, "esg").map((s) => ({
        date: String(s.publishedAt || todayStr).slice(0, 10),
        section: getSectionLabel(s.section),
        esgPillars: inferClientEsgPillars(s).join("；"),
        score: s.score ?? "",
        mediaCount: s.mediaCount ?? 1,
        region: s.originRegion === "intl" ? "國際外電" : "台灣／華文",
        source: s.source || "",
        title: s.title || "",
        metrics: (Array.isArray(s.core_facts) ? s.core_facts : [])
          .map((f) => String(f?.metric || "").trim())
          .filter(Boolean)
          .slice(0, 3)
          .join("；"),
        summary: s.summary || "",
        facts: (Array.isArray(s.core_facts) ? s.core_facts : []).map((f) => String(f?.text || "").trim()).filter(Boolean),
        url: s.url || "",
      }));
    }

    if (scope === "saved") {
      const liveByUrl = new Map(((payload && payload.stories) || []).map((s) => [s.url, s]));
      const savedEntries = Object.values(state.savedStories).sort((a, b) =>
        String(b.savedAt || "").localeCompare(String(a.savedAt || ""))
      );
      return savedEntries.map((item) => {
        const live = liveByUrl.get(item.url);
        const merged = live || item;
        const secKey = normalizeSectionKey(merged.section);
        return {
          date: String(live?.publishedAt || item.date || item.savedAt || todayStr).slice(0, 10),
          section: getSectionLabel(secKey),
          esgPillars: inferClientEsgPillars(merged).join("；"),
          score: live?.score ?? item.score ?? "",
          mediaCount: live?.mediaCount ?? "",
          region: live ? (live.originRegion === "intl" ? "國際外電" : "台灣／華文") : "",
          source: merged.source || "歷史歸檔",
          title: merged.title || "",
          metrics: live
            ? (live.core_facts || [])
                .map((f) => String(f?.metric || "").trim())
                .filter(Boolean)
                .slice(0, 3)
                .join("；")
            : Array.isArray(item.metrics)
            ? item.metrics.map((m) => String(m || "").trim()).filter(Boolean).slice(0, 3).join("；")
            : "",
          summary: live?.summary || item.outline || item.summary || "",
          facts: live ? (live.core_facts || []).map((f) => String(f?.text || "").trim()).filter(Boolean) : [],
          url: item.url || "",
        };
      });
    }

    // scope === "archive"
    const allDays = Array.isArray(state.archive?.days) ? state.archive.days : [];
    const q = state.query.trim();
    const matcher = buildSearchMatcher(q);
    const activeArchPillar = state.archiveSection === "esg" ? state.esgPillar : "all";
    const rows = [];
    for (const day of allDays) {
      const dateStr = String(day.date || "");
      if (state.archiveMonth !== "all" && !dateStr.startsWith(state.archiveMonth)) continue;
      for (const it of Array.isArray(day.items) ? day.items : []) {
        if (state.archiveSection !== "all" && it.section !== state.archiveSection) continue;
        if (activeArchPillar !== "all" && !matchesEsgPillar(it, activeArchPillar)) continue;
        if (matcher) {
          const hay =
            it._searchHay ||
            `${it.title || ""} ${it.outline || ""} ${it.source || ""} ${it.section || ""} ${getSectionLabel(it.section)} ${dateStr}`.toLowerCase();
          if (!matcher(hay)) continue;
        }
        rows.push({
          date: dateStr,
          section: getSectionLabel(normalizeSectionKey(it.section)),
          esgPillars: inferClientEsgPillars(it).join("；"),
          score: it.score ?? "",
          mediaCount: "",
          region: "",
          source: it.source || "",
          title: it.title || "",
          metrics: Array.isArray(it.metrics) ? it.metrics.filter(Boolean).join("；") : "",
          summary: it.outline || "",
          facts: [],
          url: it.url || "",
        });
      }
    }
    return rows;
  }

  function escapeCsvCell(val) {
    let s = String(val ?? "")
      .replace(/\r?\n|\r/g, " ")
      .trim();
    if (/^[=+\-@]/.test(s)) {
      s = `'${s}`;
    }
    return `"${s.replace(/"/g, '""')}"`;
  }

  function triggerBlobDownload(filename, mimeType, content) {
    const blob = new Blob([content], { type: mimeType });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
  }

  function escapeYamlDoubleQuoted(val) {
    return String(val ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\r?\n|\r/g, " ")
      .trim();
  }

  function escapeMdLinkText(val) {
    return String(val ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/([|\[\]])/g, "\\$1")
      .replace(/\r?\n|\r/g, " ")
      .trim();
  }

  function escapeMdLinkUrl(val) {
    return String(val ?? "")
      .trim()
      .replace(/\(/g, "%28")
      .replace(/\)/g, "%29")
      .replace(/\s+/g, "%20");
  }

  async function exportResearchDataset(format, scope, triggerBtn = null) {
    if (exportInFlight) return;
    exportInFlight = true;
    const origLabel = triggerBtn ? triggerBtn.textContent : "";
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = "匯出中…";
    }
    try {
      if (scope === "archive") {
        if (!state.archive) {
          await loadArchiveData(false);
        }
        if (state.archiveIndex) {
          await ensureArchiveMonthsLoaded(state.archiveMonth !== "all" ? [state.archiveMonth] : "all", false);
        }
      }
      const records = buildResearchExportRecords(scope);
      if (!records.length) {
        showSyncBanner("目前篩選條件下沒有可匯出的報導紀錄", { tone: "warn", autoHideMs: 3200 });
        return;
      }
      const dateStamp = state.payload?.date || new Date().toISOString().slice(0, 10);
      const scopeSlug =
        scope === "esg"
          ? "esg"
          : scope === "saved"
          ? "saved"
          : state.archiveSection === "esg"
          ? "archive-esg"
          : "archive";

      if (format === "csv") {
        const headers = [
          "日期 (Date)",
          "領域 (Section)",
          "ESG構面 (ESG_Pillars)",
          "重要性評分 (Score)",
          "跨媒共鳴數 (Media_Count)",
          "來源地區 (Region)",
          "主來源媒體 (Primary_Source)",
          "標題 (Title)",
          "核心量化指標 (Key_Metrics)",
          "摘要或大綱 (Summary_Outline)",
          "原始連結 (URL)",
        ];
        const csvLines = [
          headers.map(escapeCsvCell).join(","),
          ...records.map((r) =>
            [
              r.date,
              r.section,
              r.esgPillars,
              r.score,
              r.mediaCount,
              r.region,
              r.source,
              r.title,
              r.metrics,
              r.summary,
              r.url,
            ]
              .map(escapeCsvCell)
              .join(",")
          ),
        ];
        const filename = `kyles-news-${scopeSlug}-${dateStamp}.csv`;
        triggerBlobDownload(filename, "text/csv;charset=utf-8", "\uFEFF" + csvLines.join("\r\n") + "\r\n");
        showSyncBanner(`✓ 已匯出 ${records.length} 筆研究資料（${filename}）`, { tone: "info", autoHideMs: 3800 });
        return;
      }

      // Markdown 文獻摘要匯出
      const scopeTitleMap = {
        esg: "當期 ESG 與環境永續報導",
        archive: "歷日永久新聞歸檔",
        saved: "個人收藏研究清單",
      };
      const activePillar =
        (scope === "esg" || (scope === "archive" && state.archiveSection === "esg")) && state.esgPillar !== "all"
          ? state.esgPillar
          : "全部構面";
      const mdCellEsc = (s) => String(s || "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
      const lines = [
        "---",
        `title: "${escapeYamlDoubleQuoted(`Kyle's News 研究文獻匯出 — ${scopeTitleMap[scope] || scope}`)}"`,
        `exported_at: "${new Date().toISOString()}"`,
        `scope: "${escapeYamlDoubleQuoted(scopeSlug)}"`,
        `esg_pillar: "${escapeYamlDoubleQuoted(activePillar)}"`,
        `query: "${escapeYamlDoubleQuoted(state.query.trim())}"`,
        `record_count: ${records.length}`,
        "---",
        "",
        `# Kyle’s News 研究資料匯出：${scopeTitleMap[scope] || scope}`,
        "",
        `- **匯出日期**：${dateStamp}（共 **${records.length}** 筆）`,
        `- **ESG 構面篩選**：${activePillar}${state.query.trim() ? ` ｜ **關鍵字**：「${state.query.trim()}」` : ""}`,
        "",
        "## 總覽索引表",
        "",
        "| 日期 | 領域 / ESG 構面 | 評分 | 來源 | 標題 | 核心數據 |",
        "| :--- | :--- | :---: | :--- | :--- | :--- |",
        ...records.map((r) => {
          const tagCol = r.esgPillars ? `${r.section}（${r.esgPillars}）` : r.section;
          const safeTitle = escapeMdLinkText(r.title);
          const safeUrl = escapeMdLinkUrl(r.url);
          const linkTitle = safeUrl ? `[${safeTitle}](${safeUrl})` : safeTitle;
          return `| ${mdCellEsc(r.date)} | ${mdCellEsc(tagCol)} | ${mdCellEsc(r.score || "—")} | ${mdCellEsc(r.source)} | ${linkTitle} | ${mdCellEsc(r.metrics || "—")} |`;
        }),
        "",
        "## 逐篇摘要與核實事實",
        "",
        ...records.flatMap((r, idx) => {
          const safeTitle = escapeMdLinkText(r.title);
          const safeUrl = escapeMdLinkUrl(r.url);
          const itemLines = [
            `### ${idx + 1}. ${safeUrl ? `[${safeTitle}](${safeUrl})` : safeTitle}`,
            `- **日期**：${r.date} ｜ **來源**：${r.source}${r.score ? ` ｜ **評分**：${r.score}/100` : ""}${r.esgPillars ? ` ｜ **ESG 構面**：${r.esgPillars}` : ""}`,
            r.summary ? `- **摘要**：${r.summary}` : "",
            ...r.facts.map((f) => `  - 核實事實：${f}`),
            "",
          ];
          return itemLines.filter((ln, i) => ln !== "" || i === itemLines.length - 1);
        }),
      ];
      const filename = `kyles-news-${scopeSlug}-${dateStamp}.md`;
      triggerBlobDownload(filename, "text/markdown;charset=utf-8", lines.join("\n"));
      showSyncBanner(`✓ 已匯出 ${records.length} 筆 Markdown 研究筆記（${filename}）`, { tone: "info", autoHideMs: 3800 });
    } catch (err) {
      showSyncBanner(`研究資料匯出失敗（${err?.message || "請稍後重試"}）`, { tone: "warn", autoHideMs: 4200 });
    } finally {
      exportInFlight = false;
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = origLabel;
      }
    }
  }

  function bindEvents() {
    document.addEventListener("click", (ev) => {
      const themeBtn = ev.target.closest("[data-theme-toggle]");
      if (themeBtn) {
        const nextTheme = getEffectiveTheme() === "dark" ? "light" : "dark";
        applyTheme(nextTheme, true);
        return;
      }

      const closeModalEl = ev.target.closest("[data-close-modal]");
      if (closeModalEl) {
        closeAllModals();
        return;
      }

      const kbdHelpBtn = ev.target.closest("[data-open-kbd-help]");
      if (kbdHelpBtn) {
        openKbdModal();
        return;
      }

      const toastActionBtn = ev.target.closest("[data-toast-action]");
      if (toastActionBtn) {
        const fn = activeToastAction;
        hideToast();
        if (typeof fn === "function") fn();
        return;
      }

      const toastCloseBtn = ev.target.closest("[data-toast-close]");
      if (toastCloseBtn) {
        hideToast();
        return;
      }

      const hideReadBtn = ev.target.closest("[data-toggle-hide-read]");
      if (hideReadBtn) {
        toggleHideRead();
        return;
      }

      const briefingStoryBtn = ev.target.closest("[data-briefing-story]");
      if (briefingStoryBtn) {
        const sid = briefingStoryBtn.getAttribute("data-briefing-story") || "";
        if (sid) {
          state.savedOnly = false;
          let card = document.querySelector(`article[data-story-id="${CSS.escape(sid)}"]`);
          if (!card) {
            if (state.hideRead) {
              state.hideRead = false;
              updateHideReadButton();
            }
            if (state.tab !== "all") {
              state.tab = "all";
              syncUrlState();
            }
            renderCache.frontStoriesKey = "";
            renderAll();
            card = document.querySelector(`article[data-story-id="${CSS.escape(sid)}"]`);
          }
          if (card) {
            document.querySelectorAll(".story-kbd-focus").forEach((el) => el.classList.remove("story-kbd-focus"));
            card.classList.add("story-kbd-focus");
            if (typeof card.scrollIntoView === "function") {
              card.scrollIntoView({ behavior: "smooth", block: "start" });
            }
            setTimeout(() => card.classList.remove("story-kbd-focus"), 3500);
          }
        }
        return;
      }

      const briefingTabBtn = ev.target.closest("[data-briefing-tab]");
      if (briefingTabBtn) {
        const tab = briefingTabBtn.getAttribute("data-briefing-tab") || "markets";
        state.savedOnly = false;
        setTab(tab);
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      const jumpEsgPillarBtn = ev.target.closest("[data-jump-esg-pillar], .esg-pillar");
      if (jumpEsgPillarBtn) {
        const rawPillar = (
          jumpEsgPillarBtn.getAttribute("data-jump-esg-pillar") ||
          jumpEsgPillarBtn.textContent ||
          ""
        ).trim();
        const matched = VALID_ESG_PILLARS.find((p) => p !== "all" && rawPillar.includes(p));
        if (matched) {
          state.savedOnly = false;
          state.esgPillar = matched;
          setTab("esg");
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
        return;
      }

      const citeStoryBtn = ev.target.closest("[data-copy-cite]");
      if (citeStoryBtn) {
        const sid = citeStoryBtn.getAttribute("data-copy-cite") || "";
        const story = (state.payload?.stories || []).find((s) => s.id === sid);
        if (story) {
          const citeText = formatStoryCitation(story, state.payload?.date || "");
          copyTextToClipboard(citeText).then((ok) => {
            showToast(ok ? "已複製引用格式至剪貼簿" : "無法存取剪貼簿，請手動複製", { autoHideMs: 3000 });
          });
        }
        return;
      }

      const citeArchBtn = ev.target.closest("[data-copy-cite-archive]");
      if (citeArchBtn) {
        const url = citeArchBtn.getAttribute("data-copy-cite-archive") || "";
        const archHit = findArchiveItemByUrl(url);
        const savedHit = state.savedStories[url];
        const targetItem = archHit
          ? { ...archHit.item, date: archHit.date }
          : savedHit || {
              url,
              date: citeArchBtn.getAttribute("data-arch-date") || "",
              title: citeArchBtn.closest("li, article")?.querySelector("a")?.textContent?.trim() || "",
              source: "",
            };
        const citeText = formatStoryCitation(targetItem, citeArchBtn.getAttribute("data-arch-date") || "");
        copyTextToClipboard(citeText).then((ok) => {
          showToast(ok ? "已複製引用格式至剪貼簿" : "無法存取剪貼簿，請手動複製", { autoHideMs: 3000 });
        });
        return;
      }

      const loadOlderMonthsBtn = ev.target.closest("[data-load-older-months]");
      if (loadOlderMonthsBtn) {
        loadNeededArchiveMonths("all");
        return;
      }

      const quoteLink = ev.target.closest("[data-quote-id]");
      if (quoteLink && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && ev.button === 0) {
        const qid = quoteLink.getAttribute("data-quote-id");
        if (qid && state.payload) {
          ev.preventDefault();
          openQuoteModal(qid);
          return;
        }
      }

      const searchFromQuoteBtn = ev.target.closest("[data-search-from-quote]");
      if (searchFromQuoteBtn) {
        const kw = searchFromQuoteBtn.getAttribute("data-search-from-quote") || "";
        closeAllModals();
        state.savedOnly = false;
        state.tab = "all";
        state.query = kw;
        const input = document.getElementById("news-search");
        if (input) input.value = kw;
        syncUrlState();
        renderAll();
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      const searchInArchiveBtn = ev.target.closest("[data-search-in-archive]");
      if (searchInArchiveBtn) {
        state.savedOnly = false;
        state.archiveMonth = "all";
        setTab("archive");
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      const ytPlayBtn = ev.target.closest("[data-yt-play]");
      if (ytPlayBtn) {
        const vid = ytPlayBtn.getAttribute("data-yt-play");
        const box = ytPlayBtn.closest(".yt-lite-player");
        if (vid && box) {
          box.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(vid)}?autoplay=1&rel=0" title="游庭皓的財經皓角 YouTube 播放器" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
        }
        return;
      }

      const savedViewBtn = ev.target.closest("[data-toggle-saved-view]");
      if (savedViewBtn) {
        state.savedOnly = !state.savedOnly;
        renderAll();
        return;
      }

      const clearReadBtn = ev.target.closest("[data-clear-read]");
      if (clearReadBtn) {
        state.readUrls.clear();
        persistReadSet(state.readUrls);
        renderCache.frontStoriesKey = "";
        renderCache.pureGridKey = "";
        renderCache.archiveKey = "";
        applySavedAndReadClassesToDom();
        if (state.tab === "archive" && !state.savedOnly) renderArchive();
        else if (state.savedOnly || state.hideRead) renderAll();
        showToast("已清除所有已讀標記", { autoHideMs: 2500 });
        return;
      }

      const restoreRemovedBookmark = (bmUrl, bmEntry) => {
        state.savedStories[bmUrl] = bmEntry;
        persistSavedMap(state.savedStories);
        state.savedVersion += 1;
        renderCache.pureGridKey = "";
        if (state.savedOnly) renderAll();
        else applySavedAndReadClassesToDom();
        showToast("已復原收藏", { autoHideMs: 2200 });
      };

      const bmStoryBtn = ev.target.closest("[data-bookmark-story]");
      if (bmStoryBtn) {
        const sid = bmStoryBtn.getAttribute("data-bookmark-story");
        const story = (state.payload?.stories || []).find((s) => s.id === sid);
        const card = bmStoryBtn.closest("article[data-story-id]");
        const url = story?.url || card?.getAttribute("data-story-url") || sid;
        if (url) {
          if (state.savedStories[url]) {
            const removed = { ...state.savedStories[url] };
            delete state.savedStories[url];
            persistSavedMap(state.savedStories);
            state.savedVersion += 1;
            if (state.savedOnly) renderAll();
            else applySavedAndReadClassesToDom();
            showToast("已移出收藏", {
              actionLabel: "復原",
              onAction: () => restoreRemovedBookmark(url, removed),
              autoHideMs: 4000,
            });
          } else {
            const metrics = Array.isArray(story?.core_facts)
              ? story.core_facts.map((f) => String(f?.metric || "").trim()).filter(Boolean).slice(0, 3)
              : [];
            state.savedStories[url] = {
              id: sid,
              url,
              date: String(story?.publishedAt || state.payload?.date || "").slice(0, 10),
              score: story?.score || "",
              title: story?.title || card?.querySelector("h3")?.textContent?.trim() || "",
              source: story?.source || "",
              section: story?.section || "business_tech",
              esgDimensions: inferClientEsgPillars(story),
              metrics,
              outline: story?.summary || "",
              savedAt: new Date().toISOString(),
            };
            persistSavedMap(state.savedStories);
            state.savedVersion += 1;
            if (state.savedOnly) renderAll();
            else applySavedAndReadClassesToDom();
          }
        }
        return;
      }

      const bmArchBtn = ev.target.closest("[data-bookmark-archive]");
      if (bmArchBtn) {
        const url = bmArchBtn.getAttribute("data-bookmark-archive") || "";
        if (url) {
          if (state.savedStories[url]) {
            const removed = { ...state.savedStories[url] };
            delete state.savedStories[url];
            persistSavedMap(state.savedStories);
            state.savedVersion += 1;
            if (state.savedOnly) renderAll();
            else applySavedAndReadClassesToDom();
            showToast("已移出收藏", {
              actionLabel: "復原",
              onAction: () => restoreRemovedBookmark(url, removed),
              autoHideMs: 4000,
            });
          } else {
            const archHit = findArchiveItemByUrl(url);
            const archItem = archHit?.item || null;
            const archSec = archItem?.section || bmArchBtn.getAttribute("data-arch-section") || "business_tech";
            const archTitle = archItem?.title || bmArchBtn.getAttribute("data-arch-title") || "";
            const archOutline = archItem?.outline || archItem?.summary || bmArchBtn.getAttribute("data-arch-outline") || "";
            const archDate = archHit?.date || bmArchBtn.getAttribute("data-arch-date") || "";
            const archScore = archItem?.score ?? (bmArchBtn.getAttribute("data-arch-score") || "");
            const archMetrics = Array.isArray(archItem?.metrics)
              ? archItem.metrics.map((m) => String(m || "").trim()).filter(Boolean)
              : [];
            state.savedStories[url] = {
              id: archItem?.id || url,
              url,
              date: archDate,
              score: archScore,
              title: archTitle,
              source: archItem?.source || bmArchBtn.getAttribute("data-arch-source") || "",
              section: normalizeSectionKey(archSec),
              esgDimensions: inferClientEsgPillars(archItem || { section: archSec, title: archTitle, outline: archOutline }),
              metrics: archMetrics,
              outline: archOutline,
              savedAt: new Date().toISOString(),
            };
            persistSavedMap(state.savedStories);
            state.savedVersion += 1;
            if (state.savedOnly) renderAll();
            else applySavedAndReadClassesToDom();
          }
        }
        return;
      }

      const storyLink = ev.target.closest("[data-story-link]");
      if (storyLink) {
        const sid = storyLink.getAttribute("data-story-link") || "";
        const href = storyLink.getAttribute("href") || "";
        markStoryReadByIdOrUrl(href, sid);
      }

      const archLink = ev.target.closest("[data-archive-link]");
      if (archLink) {
        const href = archLink.getAttribute("data-archive-link") || "";
        markStoryReadByIdOrUrl(href, "");
      }

      const marketsBtn = ev.target.closest("[data-toggle-markets]");
      if (marketsBtn) {
        state.marketsCollapsed = !state.marketsCollapsed;
        try {
          localStorage.setItem(MARKETS_STORAGE_KEY, state.marketsCollapsed ? "1" : "0");
        } catch (_err) {
          // ignore
        }
        renderAll();
        return;
      }

      const backTopBtn = ev.target.closest("[data-back-to-top]");
      if (backTopBtn) {
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      const refreshBtn = ev.target.closest("[data-refresh-news]");
      if (refreshBtn) {
        refreshLatestNews({ silent: false, triggerCloud: true });
        return;
      }

      const focusMktBtn = ev.target.closest("[data-focus-market]");
      if (focusMktBtn) {
        const nextMkt = focusMktBtn.getAttribute("data-focus-market") === "morning" ? "morning" : "evening";
        state.focusMarket = nextMkt;
        renderFrontTicker(state.payload, state.focusMarket);
        return;
      }

      const perspToggle = ev.target.closest("[data-toggle-perspective]");
      if (perspToggle) {
        const sid = perspToggle.getAttribute("data-toggle-perspective");
        if (!sid) return;
        const willOpen = !state.expandedPerspectives.has(sid);
        if (willOpen) {
          state.expandedPerspectives.add(sid);
        } else {
          state.expandedPerspectives.delete(sid);
        }
        document.querySelectorAll(`article[data-story-id="${CSS.escape(sid)}"]`).forEach((card) => {
          const btn = card.querySelector("[data-toggle-perspective]");
          const bodyEl = card.querySelector(".perspective-panel__body");
          const lbl = btn?.querySelector("[data-toggle-label]");
          if (btn) btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
          if (bodyEl) syncPerspectiveBodyAccessibility(bodyEl, willOpen);
          if (lbl) lbl.textContent = willOpen ? "收合" : "展開";
        });
        scheduleScrollUiSync();
        return;
      }

      const refreshQuotesBtn = ev.target.closest("[data-refresh-quotes]");
      if (refreshQuotesBtn) {
        refreshLiveMarketQuotes({ silent: false });
        return;
      }

      const tabBtn = ev.target.closest("[data-tab]");
      if (tabBtn) {
        state.savedOnly = false;
        setTab(tabBtn.getAttribute("data-tab") || "all");
        return;
      }

      const openMarketsBtn = ev.target.closest("[data-open-markets-tab]");
      if (openMarketsBtn) {
        setTab("markets");
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      const scopeBtn = ev.target.closest("[data-market-scope]");
      if (scopeBtn) {
        const nextScope = scopeBtn.getAttribute("data-market-scope") || "all";
        state.marketScope = nextScope;
        if (nextScope === "tw") {
          state.heatmapSource = "tw_stocks";
          state.heatmapPinned = false;
        } else if (nextScope === "us") {
          state.heatmapSource = "AllUSA";
          state.heatmapPinned = false;
        }
        syncUrlState();
        renderAllMarketsTab(state.payload);
        return;
      }

      const heatmapBtn = ev.target.closest("[data-heatmap-source]");
      if (heatmapBtn) {
        state.heatmapSource = heatmapBtn.getAttribute("data-heatmap-source") || "tw_stocks";
        state.heatmapPinned = true;
        state.heatmapCollapsed = false;
        syncUrlState();
        renderAllMarketsTab(state.payload);
        return;
      }

      const toggleHeatmapBtn = ev.target.closest("[data-toggle-heatmap]");
      if (toggleHeatmapBtn) {
        state.heatmapCollapsed = !state.heatmapCollapsed;
        renderAllMarketsTab(state.payload);
        return;
      }

      const exportBtn = ev.target.closest("[data-export-research]");
      if (exportBtn) {
        const fmt = exportBtn.getAttribute("data-export-research") === "md" ? "md" : "csv";
        const scope = exportBtn.getAttribute("data-export-scope") || "esg";
        exportResearchDataset(fmt, scope, exportBtn);
        return;
      }

      const pillarBtn = ev.target.closest("[data-esg-pillar]");
      if (pillarBtn) {
        const nextPillar = pillarBtn.getAttribute("data-esg-pillar") || "all";
        state.esgPillar = VALID_ESG_PILLARS.includes(nextPillar) ? nextPillar : "all";
        syncUrlState();
        if (state.tab === "archive") {
          if (state.archiveIndex) {
            const targets = state.archiveMonth === "all" ? "all" : [state.archiveMonth];
            loadNeededArchiveMonths(targets);
          } else {
            renderArchive();
          }
        } else {
          renderAll();
        }
        return;
      }

      const resetPillarBtn = ev.target.closest("[data-reset-esg-pillar]");
      if (resetPillarBtn) {
        state.esgPillar = "all";
        state.query = "";
        const input = document.getElementById("news-search");
        if (input) input.value = "";
        syncUrlState();
        renderAll();
        return;
      }

      const jumpArchEsgBtn = ev.target.closest("[data-jump-archive-esg]");
      if (jumpArchEsgBtn) {
        state.savedOnly = false;
        state.archiveSection = "esg";
        state.archiveMonth = "all";
        setTab("archive");
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      const archSecBtn = ev.target.closest("[data-archive-section]");
      if (archSecBtn) {
        state.archiveSection = archSecBtn.getAttribute("data-archive-section") || "all";
        if (state.archiveSection !== "esg") {
          state.esgPillar = "all";
        }
        syncUrlState();
        if (state.archiveSection === "esg" && state.archiveIndex && state.archiveMonth === "all") {
          loadNeededArchiveMonths("all");
        } else {
          renderArchive();
        }
        return;
      }

      const archExpandBtn = ev.target.closest("[data-archive-expand-all]");
      if (archExpandBtn) {
        state.archiveExpandAll = !state.archiveExpandAll;
        if (state.archiveExpandAll && state.archiveIndex) {
          loadNeededArchiveMonths("all");
        } else {
          renderArchive();
        }
        return;
      }

      const retryArchBtn = ev.target.closest("[data-retry-archive]");
      if (retryArchBtn) {
        loadArchiveData(true);
        return;
      }

      const resetArchBtn = ev.target.closest("[data-reset-archive]");
      if (resetArchBtn) {
        state.archiveMonth = "all";
        state.archiveSection = "all";
        state.esgPillar = "all";
        state.query = "";
        const input = document.getElementById("news-search");
        if (input) input.value = "";
        const sel = document.getElementById("archive-month-filter");
        if (sel) sel.value = "all";
        syncUrlState();
        renderArchive();
        return;
      }

      const toggleBtn = ev.target.closest("[data-toggle-story]");
      if (toggleBtn) {
        const sid = toggleBtn.getAttribute("data-toggle-story");
        if (!sid) return;
        const willOpen = !state.expandedIds.has(sid);
        if (willOpen) {
          state.expandedIds.add(sid);
        } else {
          state.expandedIds.delete(sid);
        }
        document.querySelectorAll(`article[data-story-id="${CSS.escape(sid)}"]`).forEach((card) => {
          syncCardDrawerState(card, sid, willOpen);
        });
        scheduleScrollUiSync();
        return;
      }

      const resetBtn = ev.target.closest("[data-reset-filters]");
      if (resetBtn) {
        state.savedOnly = false;
        state.hideRead = false;
        updateHideReadButton();
        state.esgPillar = "all";
        state.query = "";
        const input = document.getElementById("news-search");
        if (input) input.value = "";
        syncUrlState();
        renderAll();
      }
    });

    const searchInput = document.getElementById("news-search");
    if (searchInput) {
      let searchDebounceTimer = null;
      let isComposing = false;
      const applySearchQuery = (nextVal) => {
        if (searchDebounceTimer) {
          clearTimeout(searchDebounceTimer);
          searchDebounceTimer = null;
        }
        state.query = nextVal;
        syncUrlState();
        if (state.savedOnly) {
          renderAll();
        } else if (state.tab === "archive") {
          if (state.archiveIndex && nextVal.trim()) {
            loadNeededArchiveMonths("all");
          } else {
            renderArchive();
          }
        } else {
          renderAll();
        }
      };
      searchInput.addEventListener("compositionstart", () => {
        isComposing = true;
      });
      searchInput.addEventListener("compositionend", (ev) => {
        isComposing = false;
        applySearchQuery(ev.target.value || "");
      });
      searchInput.addEventListener("input", (ev) => {
        if (isComposing) return;
        const val = ev.target.value || "";
        if (!val.trim()) {
          applySearchQuery("");
          return;
        }
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
          applySearchQuery(val);
        }, 120);
      });
      searchInput.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          applySearchQuery(searchInput.value || "");
        }
      });
    }

    const monthSelect = document.getElementById("archive-month-filter");
    if (monthSelect) {
      monthSelect.addEventListener("change", (ev) => {
        state.archiveMonth = ev.target.value || "all";
        syncUrlState();
        if (state.archiveIndex) {
          const targets = state.archiveMonth === "all" ? "all" : [state.archiveMonth];
          loadNeededArchiveMonths(targets);
        } else {
          renderArchive();
        }
      });
    }

    if (window.matchMedia) {
      const mql = window.matchMedia("(prefers-color-scheme: dark)");
      const onSystemThemeChange = (e) => {
        if (!getStoredTheme()) {
          applyTheme(e.matches ? "dark" : "light", false);
        }
      };
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", onSystemThemeChange);
      }
      const mobileMql = window.matchMedia("(max-width: 64rem)");
      if (typeof mobileMql.addEventListener === "function") {
        mobileMql.addEventListener("change", () => applySavedAndReadClassesToDom());
      }
    }

    document.addEventListener("keydown", (ev) => {
      const input = document.getElementById("news-search");
      const tag = (document.activeElement?.tagName || "").toLowerCase();
      const inField = tag === "input" || tag === "textarea" || tag === "select";

      if (ev.key === "Escape") {
        if (closeAllModals()) {
          ev.preventDefault();
          return;
        }
        if (document.activeElement === input && input) {
          if (input.value || state.query.trim()) {
            input.value = "";
            state.query = "";
            syncUrlState();
            if (state.savedOnly) renderAll();
            else if (state.tab === "archive") renderArchive();
            else renderAll();
          }
          input.blur();
          return;
        }
        if (state.query.trim()) {
          state.query = "";
          if (input) input.value = "";
          syncUrlState();
          if (state.savedOnly) renderAll();
          else if (state.tab === "archive") renderArchive();
          else renderAll();
          return;
        }
        if (state.savedOnly) {
          state.savedOnly = false;
          renderAll();
        }
        return;
      }

      if (ev.key === "Tab") {
        const openModal = document.querySelector(".editorial-modal:not([hidden])");
        if (openModal) {
          const focusables = Array.from(
            openModal.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')
          );
          if (focusables.length > 0) {
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (ev.shiftKey && document.activeElement === first) {
              ev.preventDefault();
              last.focus();
            } else if (!ev.shiftKey && document.activeElement === last) {
              ev.preventDefault();
              first.focus();
            }
          }
          return;
        }
      }

      const openModalEl = document.querySelector(".editorial-modal:not([hidden])");
      if (openModalEl) {
        if (ev.key === "?" && openModalEl.id === "kbd-modal") {
          ev.preventDefault();
          closeAllModals();
        }
        return;
      }

      if ((ev.key === "Enter" || ev.key === " ") && document.activeElement?.matches?.("[data-toggle-story]:not(button)")) {
        ev.preventDefault();
        document.activeElement.click();
        return;
      }

      if (inField || ev.metaKey || ev.ctrlKey || ev.altKey) return;

      if (ev.key === "/" && input) {
        ev.preventDefault();
        input.focus();
        input.select();
        return;
      }

      if (ev.key === "?") {
        ev.preventDefault();
        const km = document.getElementById("kbd-modal");
        if (km) {
          if (km.hidden) openKbdModal();
          else closeAllModals();
        }
        return;
      }

      if (ev.key === "h") {
        ev.preventDefault();
        toggleHideRead();
        return;
      }

      const tabKeys = {
        "1": "all",
        "2": "markets",
        "3": "business_tech",
        "4": "esg",
        "5": "deep",
        "6": "archive",
      };
      if (tabKeys[ev.key]) {
        ev.preventDefault();
        state.savedOnly = false;
        state.kbdStoryIndex = -1;
        setTab(tabKeys[ev.key]);
        return;
      }

      const getNavigableItems = () => {
        const sel = state.tab === "archive" && !state.savedOnly
          ? "li.archive-item[data-archive-url]"
          : "article[data-story-id]";
        return Array.from(document.querySelectorAll(sel)).filter(
          (el) => el.offsetParent !== null && !el.closest("[hidden]")
        );
      };

      if (ev.key === "j" || ev.key === "k") {
        const cards = getNavigableItems();
        if (!cards.length) return;
        ev.preventDefault();
        document.querySelectorAll(".story-kbd-focus").forEach((el) => el.classList.remove("story-kbd-focus"));
        if (ev.key === "j") {
          state.kbdStoryIndex = Math.min(cards.length - 1, state.kbdStoryIndex + 1);
        } else {
          state.kbdStoryIndex = state.kbdStoryIndex <= 0 ? 0 : state.kbdStoryIndex - 1;
        }
        const active = cards[state.kbdStoryIndex];
        if (active) {
          const parentDetails = active.closest("details.archive-day");
          if (parentDetails) parentDetails.setAttribute("open", "");
          active.classList.add("story-kbd-focus");
          if (typeof active.scrollIntoView === "function") {
            active.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        }
        return;
      }

      if (ev.key === "o" || ev.key === "s" || ev.key === "e") {
        const active = document.querySelector("article.story-kbd-focus[data-story-id], li.archive-item.story-kbd-focus[data-archive-url]");
        if (!active) return;
        ev.preventDefault();
        if (ev.key === "o") {
          const link = active.querySelector("[data-story-link], [data-archive-link]");
          if (link && link.href) {
            markStoryReadByIdOrUrl(link.href, active.getAttribute("data-story-id") || "");
            window.open(link.href, "_blank", "noopener,noreferrer");
          }
        } else if (ev.key === "s") {
          const bm = active.querySelector("[data-bookmark-story], [data-bookmark-archive]");
          if (bm) bm.click();
          if (state.savedOnly) {
            const nextCards = getNavigableItems();
            if (nextCards.length > 0) {
              state.kbdStoryIndex = Math.max(0, Math.min(state.kbdStoryIndex, nextCards.length - 1));
              nextCards[state.kbdStoryIndex].classList.add("story-kbd-focus");
            } else {
              state.kbdStoryIndex = -1;
            }
          }
        } else if (ev.key === "e") {
          const toggle = active.querySelector("button.factcheck-toggle, [data-toggle-story]");
          if (toggle) {
            toggle.click();
          } else {
            const parentDetails = active.closest("details.archive-day");
            if (parentDetails) {
              if (parentDetails.hasAttribute("open")) parentDetails.removeAttribute("open");
              else parentDetails.setAttribute("open", "");
            }
          }
        }
      }
    });

    const primaryTabsEl = document.querySelector(".primary-tabs");
    const tickerRailEl = document.getElementById("front-ticker-rail");
    if (primaryTabsEl) {
      primaryTabsEl.addEventListener("scroll", () => syncHorizontalScrollCue(primaryTabsEl), { passive: true });
      syncHorizontalScrollCue(primaryTabsEl);
    }
    if (tickerRailEl) {
      tickerRailEl.addEventListener("scroll", () => syncHorizontalScrollCue(tickerRailEl), { passive: true });
      syncHorizontalScrollCue(tickerRailEl);
    }

    const backTopBtns = document.querySelectorAll("[data-back-to-top]");
    const progressEl = document.getElementById("reading-progress");
    let scrollRaf = false;
    const syncScrollUi = () => {
      scrollRaf = false;
      const y = window.scrollY;
      if (backTopBtns.length) {
        const show = y > 420;
        backTopBtns.forEach((btn) => {
          setRegionVisible(btn, show);
        });
      }
      if (progressEl) {
        const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const pct = maxScroll <= 1 ? 0 : Math.max(0, Math.min(100, (y / maxScroll) * 100));
        progressEl.style.inlineSize = `${pct.toFixed(1)}%`;
      }
    };
    scheduleScrollUiSync = () => {
      if (!scrollRaf) {
        scrollRaf = true;
        window.requestAnimationFrame(syncScrollUi);
      }
    };
    window.addEventListener("scroll", scheduleScrollUiSync, { passive: true });
    syncScrollUi();

    // 自訂即時熱圖 Tooltip（取代延遲的瀏覽器原生 title）
    const tooltipEl = document.getElementById("treemap-tooltip");
    if (tooltipEl) {
      const positionTip = (clientX, clientY) => {
        const rect = tooltipEl.getBoundingClientRect();
        const pad = 12;
        const left = Math.min(window.innerWidth - rect.width - pad, Math.max(pad, clientX + 14));
        const top =
          clientY + rect.height + 18 > window.innerHeight
            ? Math.max(pad, clientY - rect.height - 12)
            : clientY + 14;
        tooltipEl.style.left = `${left}px`;
        tooltipEl.style.top = `${top}px`;
      };
      const showNodeTip = (node, clientX, clientY) => {
        const name = node.getAttribute("data-tt-name") || "";
        const code = node.getAttribute("data-tt-code") || "";
        const price = node.getAttribute("data-tt-price") || "";
        const chg = node.getAttribute("data-tt-chg") || "";
        const cap = node.getAttribute("data-tt-cap") || "";
        tooltipEl.innerHTML = `<div class="treemap-tooltip__head">
          <span class="treemap-tooltip__name">${escapeHtml(name)}</span>
          <span class="treemap-tooltip__code">${escapeHtml(code)}</span>
        </div>
        <div class="treemap-tooltip__metrics">
          <span>現價 ${escapeHtml(price)}</span>
          <span>${escapeHtml(chg)}</span>
          ${cap ? `<span>市值 ${escapeHtml(cap)}</span>` : ""}
        </div>
        <div class="treemap-tooltip__hint">點擊檢視走勢圖與相關新聞（Cmd/Ctrl+點擊開 TradingView）</div>`;
        setRegionVisible(tooltipEl, true);
        positionTip(clientX, clientY);
      };
      const hideTip = () => {
        setRegionVisible(tooltipEl, false);
      };
      document.addEventListener("pointermove", (ev) => {
        const node = ev.target.closest(".tv-treemap-node");
        if (node) {
          showNodeTip(node, ev.clientX, ev.clientY);
        } else if (!tooltipEl.hidden) {
          hideTip();
        }
      });
      document.addEventListener("focusin", (ev) => {
        const node = ev.target.closest(".tv-treemap-node");
        if (node) {
          const r = node.getBoundingClientRect();
          showNodeTip(node, r.left + r.width / 2, r.top);
        }
      });
      document.addEventListener("focusout", (ev) => {
        if (ev.target.closest(".tv-treemap-node")) hideTip();
      });
      window.addEventListener("scroll", hideTip, { passive: true });
    }

    let resizeTimer = null;
    window.addEventListener(
      "resize",
      () => {
        syncHorizontalScrollCue(document.querySelector(".primary-tabs"));
        syncHorizontalScrollCue(document.getElementById("front-ticker-rail"));
        if (state.tab !== "markets" || !state.payload || state.heatmapCollapsed) return;
        if (!state.heatmapSource.startsWith("tw_")) return;
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          refreshMarketsDomInPlace();
        }, 160);
      },
      { passive: true }
    );

    window.addEventListener("offline", () => {
      showSyncBanner("目前處於離線狀態，正檢視離線快取內容", { tone: "info" });
    });
    window.addEventListener("online", () => {
      refreshLatestNews({ silent: true });
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        updateFreshnessLabel();
        if (Date.now() - state.lastCheckedAt > 2 * 60 * 1000) {
          refreshLatestNews({ silent: true });
        } else {
          refreshLiveMarketQuotes({ silent: true });
        }
      }
    });

    setInterval(() => {
      updateFreshnessLabel();
      renderMarketSessionPills();
    }, 60 * 1000);
    setInterval(() => {
      if (document.visibilityState === "visible") {
        refreshLiveMarketQuotes({ silent: true });
      }
    }, 60 * 1000);
    setInterval(() => {
      if (document.visibilityState === "visible") {
        refreshLatestNews({ silent: true });
      }
    }, 5 * 60 * 1000);
  }

  function highlightAndFocusArchiveById(sid) {
    if (!sid || !state.archive) return false;
    const days = Array.isArray(state.archive.days) ? state.archive.days : [];
    for (const day of days) {
      const hit = (Array.isArray(day.items) ? day.items : []).find((it) => it.id === sid);
      if (hit) {
        state.savedOnly = false;
        state.archiveMonth = "all";
        state.archiveSection = "all";
        state.esgPillar = "all";
        state.tab = "archive";
        syncUrlState();
        renderAll();
        const li = document.querySelector(`li[data-archive-url="${CSS.escape(hit.url)}"]`);
        if (li) {
          const det = li.closest("details.archive-day");
          if (det) det.setAttribute("open", "");
          document.querySelectorAll(".story-kbd-focus").forEach((el) => el.classList.remove("story-kbd-focus"));
          li.classList.add("story-kbd-focus");
          if (typeof li.scrollIntoView === "function") {
            li.scrollIntoView({ behavior: "smooth", block: "start" });
          }
          setTimeout(() => li.classList.remove("story-kbd-focus"), 4500);
        }
        return true;
      }
    }
    return false;
  }

  function jumpToArchiveForStaleStory(staleSid) {
    state.savedOnly = false;
    state.archiveMonth = "all";
    state.archiveSection = "all";
    setTab("archive");
    window.scrollTo({ top: 0, behavior: "smooth" });
    const tryLocate = () => {
      if (staleSid) highlightAndFocusArchiveById(staleSid);
    };
    if (!state.archive) {
      loadArchiveData(false).then(() => {
        if (state.archiveIndex) return loadNeededArchiveMonths("all");
      }).then(tryLocate);
    } else if (state.archiveIndex) {
      loadNeededArchiveMonths("all").then(tryLocate);
    } else {
      tryLocate();
    }
  }

  function focusTargetStory({ isInitialSsr = false } = {}) {
    const sid = state.targetStoryId;
    if (!sid) return false;

    const selector = `article[data-story-id="${CSS.escape(sid)}"]`;
    let card = document.querySelector(selector);

    // 若非初次 SSR 檢查且找不到卡片，先確認是否因分頁、搜尋或隱藏已讀而過濾掉
    if (!card && !isInitialSsr && state.payload) {
      const existsInToday = (Array.isArray(state.payload.stories) ? state.payload.stories : []).some(
        (s) => s.id === sid
      );
      if (existsInToday) {
        state.savedOnly = false;
        state.hideRead = false;
        updateHideReadButton();
        state.query = "";
        const input = document.getElementById("news-search");
        if (input) input.value = "";
        state.tab = "all";
        renderCache.frontStoriesKey = "";
        renderAll();
        card = document.querySelector(selector);
      }
    }

    if (card) {
      state.focusedTargetStoryId = sid;
      state.targetStoryId = "";

      const perspBtn = card.querySelector(`[data-toggle-perspective="${CSS.escape(sid)}"]`);
      const perspBody = card.querySelector(".perspective-panel__body");
      if (perspBtn || perspBody) {
        state.expandedPerspectives.add(sid);
        if (perspBtn) {
          perspBtn.setAttribute("aria-expanded", "true");
          const lbl = perspBtn.querySelector("[data-toggle-label]");
          if (lbl) lbl.textContent = "收合";
        }
        if (perspBody) syncPerspectiveBodyAccessibility(perspBody, true);
      } else {
        // 非頭條卡片（#3–#22）：自動展開事實查核抽屜
        state.expandedIds.add(sid);
        syncCardDrawerState(card, sid, true);
      }

      document.querySelectorAll(".story-kbd-focus").forEach((el) => el.classList.remove("story-kbd-focus"));
      card.classList.add("story-kbd-focus");
      if (typeof card.scrollIntoView === "function") {
        card.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      setTimeout(() => {
        card.classList.remove("story-kbd-focus");
      }, 4500);
      return true;
    }

    // 初次 SSR DOM 尚未命中時先保留 targetStoryId，待 JSON 載入後再檢查
    if (isInitialSsr) return false;

    state.targetStoryId = "";
    state.staleTargetStoryId = sid;

    // 若已載入歷史歸檔且能依 ID 精準找到該報導，直接導向歷史歸檔該則
    if (state.archive && highlightAndFocusArchiveById(sid)) {
      return true;
    }

    // 已輪替出當期頭條（例如小工具快取舊連結）：彈出友善非阻斷 Toast 附一鍵跳轉歷史歸檔
    showToast("此篇報導已輪替出本期頭條，可能已收錄於歷史歸檔", {
      actionLabel: "前往歷史歸檔檢索",
      onAction: () => jumpToArchiveForStaleStory(sid),
      autoHideMs: 8000,
    });
    return false;
  }

  async function loadNewsData() {
    if (state.tab === "archive") {
      loadArchiveData(false);
    }

    const ssrGeneratedAt = document.body?.dataset?.generatedAt || "";
    if (newsFetchController) newsFetchController.abort();
    newsFetchController = new AbortController();
    const myController = newsFetchController;
    try {
      const { data: fresh, fromOfflineCache } = await fetchJsonWithMeta("./daily_news.json", {
        cache: "default",
        timeoutMs: 10000,
        signal: myController.signal,
      });
      if (myController.signal.aborted) return;
      preparePayloadIndex(fresh);
      state.payload = fresh;
      state.lastCheckedAt = Date.now();
      const ssrMatchesDefault =
        Boolean(ssrGeneratedAt) &&
        fresh?.generatedAt === ssrGeneratedAt &&
        state.tab === "all" &&
        !state.query.trim() &&
        !state.marketsCollapsed &&
        !state.hideRead;
      if (ssrMatchesDefault) {
        updateMasthead(fresh);
        renderFrontTicker(fresh, state.focusMarket);
        renderExecBriefing(fresh);
        const latestYt = fresh?.yutinghaoBriefing?.latest;
        if (latestYt) {
          renderCache.yutinghaoKey = `${latestYt.videoId || ""}|${latestYt.title || ""}|${latestYt.publishedAt || ""}`;
        }
        renderCache.colophonKey = `${fresh.generatedAt || ""}|${(fresh.sourcesStatus || []).length}`;
        renderCache.frontStoriesKey = `tab:all|${fresh.generatedAt || ""}|hr:0|`;
        applySavedAndReadClassesToDom();
        bindImageFallbacks();
        scheduleScrollUiSync();
      } else {
        updateMasthead(fresh);
        renderAll();
      }
      if (fromOfflineCache || navigator.onLine === false) {
        showSyncBanner("目前檢視離線快取，恢復連線後將自動同步最新資料", { tone: "info" });
      }
      if (state.targetStoryId) {
        focusTargetStory({ isInitialSsr: false });
      }
      refreshLiveMarketQuotes({ silent: true });
    } catch (err) {
      if (err && err.name === "AbortError") return;
      const hasSsrCards = document.querySelectorAll("article[data-story-id]").length > 0;
      if (hasSsrCards) {
        showSyncBanner("目前檢視離線快取，恢復連線後將自動同步最新資料", { tone: "info" });
      } else if (!state.payload && state.tab !== "archive") {
        const errBox = document.getElementById("error-state");
        if (errBox) {
          setRegionVisible(errBox, true);
          const msg = errBox.querySelector("[data-error-msg]");
          if (msg) msg.textContent = `無法讀取 ./daily_news.json（${err.message || "連線異常"}）。請先執行 python3 scripts/fetch_news.py 產出資料檔。`;
        }
      }
    }
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator) || window.location.protocol === "file:") return;
    const doReg = () => navigator.serviceWorker.register("./sw.js").catch(() => {});
    if (document.readyState === "complete") {
      doReg();
    } else {
      window.addEventListener("load", doReg, { once: true });
    }
  }

  // 全站外部縮圖防破圖攔截（Capture 階段捕捉所有動態載入或防盜鏈失敗圖片，零破圖框）
  document.addEventListener(
    "error",
    (ev) => {
      if (ev.target && ev.target.tagName === "IMG") {
        handleBrokenImage(ev.target);
      }
    },
    true
  );

  if (typeof globalThis !== "undefined" && globalThis.__KYLES_ENABLE_TEST_API__) {
    globalThis.__KYLES_TEST_API__ = {
      state,
      setRegionVisible,
      syncDrawerAccessibility,
      syncPerspectiveBodyAccessibility,
      buildTradingViewSymbolUrl,
      buildSparklineSvg,
      buildLargeChartSvg,
      computeChartPointIndex,
      buildHistoryDates,
      formatStoryCitation,
      escapeYamlDoubleQuoted,
      escapeMdLinkText,
      escapeMdLinkUrl,
      syncEsgPillarButtons,
      ensureArchiveMonthsLoaded,
      loadNeededArchiveMonths,
      renderFrontTicker,
      renderExecBriefing,
      renderArchive,
      renderAll,
      focusTargetStory,
      refreshLiveMarketQuotes,
      refreshLatestNews,
      exportResearchDataset,
      openQuoteModal,
      openKbdModal,
      closeAllModals,
      showToast,
      hideToast,
      markStoryReadByIdOrUrl,
      buildResearchExportRecords,
      toggleHideRead,
    };
  }

  applyTheme(getEffectiveTheme(), false);
  renderMarketSessionPills();
  readUrlState();
  bindEvents();
  applySavedAndReadClassesToDom();
  focusTargetStory({ isInitialSsr: true });
  loadNewsData();
  registerServiceWorker();
})();
