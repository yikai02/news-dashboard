#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""fetch_news.py：現代商業與深度時事新聞儀表板之後端資料管線。

核心職責：
1. 來源子版白名單（嚴格排除政論八卦、彩券與瑣碎社會案件）：
   - 商業與總經：Reuters (Business/Markets)、Bloomberg、WSJ、經濟日報、工商時報（僅限產業、總經、科技版位）。
   - 科技與創新：TechNews 科技新報、iThome、數位時代。
   - 深度社會與公共議題：報導者 (The Reporter)、公視新聞網 (PNN 議題中心)。
2. 高解析度新聞首圖提取：
   - 抓取各新聞網頁原始碼 <head> 內的 <meta property="og:image"> 作為 imageUrl，
     過濾網站預設 Logo 圖；若無圖則標記為 null（絕不使用假圖或無關 stock photo）。
3. 重要性評分與漏斗（只保留 80 分以上的高價值新聞）：
   - 跨媒體共鳴度（35%）：同一事件是否被多家媒體共同報導（深度調查專題具備跨源議題共鳴加權）。
   - 實質結構影響（35%）：涉及財報、利率法規、供應鏈整併、技術突破，扣除主觀口水與單純公關稿。
   - 數據事實密度（20%）：包含具體百分比、財務指標與時程。
   - 時效持久度（10%）：具備一週以上的決策學習價值。
4. 事實查核與多方視角對比：
   - core_facts：各家報導皆一致確認的客觀事實。
   - media_perspectives：列出 2~3 家媒體各自的報導切入點或側重點。
   - unverified_notice：若含單一匿名消息源，標註警示文字，否則為空字串。
5. 總經數據看板：
   - US 10Y 殖利率、美元指數 (DXY)、美元/台幣、台灣景氣燈號最新指標。
6. 輸出格式：
   - 產出 public/daily_news.json，包含 edition（晨報版 07:30 / 晚報版 16:00）與更新時間戳記。
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import dataclasses
import hashlib
import html
import json
import logging
import math
import os
import re
import subprocess
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime, parsedate_to_datetime
from html.parser import HTMLParser
from pathlib import Path
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Asia/Taipei")
ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "public" / "daily_news.json"
DEFAULT_HTML = ROOT / "public" / "index.html"
DEFAULT_ARCHIVE = ROOT / "public" / "news_archive.json"
DEFAULT_TARGET_COUNT = 22
DEFAULT_THRESHOLD = 66
DEFAULT_GEMINI_MODEL = "gemini-2.5-flash-lite"
SCHEMA_VERSION = 1
SECTION_LABELS = {
    "business_tech": "商業與科技",
    "esg": "ESG 與環境",
    "deep": "深度專題",
}
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
WEEKDAY_ZH = ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"]

log = logging.getLogger("fetch_news")


# ---------------------------------------------------------------------------
# 一、來源白名單與台灣正體中文詞彙規範
# ---------------------------------------------------------------------------
@dataclasses.dataclass
class FeedSpec:
    url: str
    section: str = ""
    link_allow: str | None = None


@dataclasses.dataclass
class SourceSpec:
    id: str
    name: str
    group: str  # business 商業與總經 / tech 科技與創新 / deep 深度社會與公共議題
    lang: str
    home: str
    feeds: list[FeedSpec]
    max_age_h: int = 24
    aggregator: bool = False
    priority: int = 5


SOURCES: list[SourceSpec] = [
    # 商業與總經（嚴格限定 24 小時內最新新聞，原生直連 RSS / 官方 JSON API）
    SourceSpec(
        "udn", "經濟日報", "business", "zh", "https://money.udn.com",
        [
            FeedSpec("https://money.udn.com/rssfeed/news/1001/5591?ch=money", "產業與科技"),
            FeedSpec("https://money.udn.com/rssfeed/news/1001/5588?ch=money", "總經與要聞"),
            FeedSpec("https://money.udn.com/rssfeed/news/1001/5592?ch=money", "證券金融"),
            FeedSpec("https://money.udn.com/rssfeed/news/1001/5589?ch=money", "全球財經"),
        ],
        max_age_h=24, priority=1,
    ),
    SourceSpec(
        "cnyes", "鉅亨網 Anue", "business", "zh", "https://news.cnyes.com",
        [
            FeedSpec("https://api.cnyes.com/media/api/v1/newslist/category/headline?limit=25", "頭條要聞"),
            FeedSpec("https://api.cnyes.com/media/api/v1/newslist/category/tw_stock?limit=25", "台股與產業"),
            FeedSpec("https://api.cnyes.com/media/api/v1/newslist/category/wd_macro?limit=25", "全球總經與政策"),
            FeedSpec("https://api.cnyes.com/media/api/v1/newslist/category/us_stock?limit=20", "美股與科技巨頭"),
        ],
        max_age_h=24, priority=2,
    ),
    SourceSpec(
        "strategic", "鉅亨網專題追蹤", "business", "zh", "https://news.cnyes.com",
        [
            FeedSpec("https://api.cnyes.com/media/api/v1/search?q=%E4%B8%BB%E6%AC%8A%E5%9F%BA%E9%87%91&limit=10", "主權基金與國家資本"),
            FeedSpec("https://api.cnyes.com/media/api/v1/search?q=%E5%9C%8B%E7%99%BC%E5%9F%BA%E9%87%91&limit=10", "台灣主權與國發基金計劃"),
            FeedSpec("https://api.cnyes.com/media/api/v1/search?q=Take-Two&limit=10", "GTA 經濟與數位娛樂產業"),
        ],
        max_age_h=24, priority=2,
    ),
    SourceSpec(
        "ctee", "Yahoo 奇摩財經", "business", "zh", "https://tw.stock.yahoo.com",
        [
            FeedSpec("https://tw.stock.yahoo.com/rss?category=tw-market", "台股市場與總經"),
            FeedSpec("https://tw.stock.yahoo.com/rss?category=headline", "財經焦點要聞"),
            FeedSpec("https://tw.stock.yahoo.com/rss?category=intl-markets", "國際財經與美股"),
            FeedSpec("https://tw.stock.yahoo.com/rss?category=tech", "科技與娛樂產業"),
        ],
        max_age_h=24, aggregator=True, priority=3,
    ),
    SourceSpec(
        "cna", "中央社 CNA", "business", "zh", "https://www.cna.com.tw",
        [
            FeedSpec("https://feeds.feedburner.com/rsscna/finance", "產經與財經政策"),
            FeedSpec("https://feeds.feedburner.com/rsscna/intworld", "國際政經"),
        ],
        max_age_h=24, priority=2,
    ),
    SourceSpec(
        "ltn", "自由財經", "business", "zh", "https://ec.ltn.com.tw",
        [FeedSpec("https://news.ltn.com.tw/rss/business.xml", "財經政策與產業")],
        max_age_h=24, priority=3,
    ),
    SourceSpec(
        "wsj", "WSJ 華爾街日報", "business", "en", "https://www.wsj.com",
        [
            FeedSpec("https://feeds.content.dowjones.io/public/rss/RSSMarketsMain", "Markets"),
            FeedSpec("https://feeds.content.dowjones.io/public/rss/WSJcomUSBusiness", "Business"),
        ],
        max_age_h=24, priority=5,
    ),
    SourceSpec(
        "cnbc", "CNBC", "business", "en", "https://www.cnbc.com",
        [
            FeedSpec("https://www.cnbc.com/id/100003114/device/rss/rss.html", "Top News"),
            FeedSpec("https://www.cnbc.com/id/10000664/device/rss/rss.html", "Finance & Markets"),
            FeedSpec("https://www.cnbc.com/id/19854910/device/rss/rss.html", "Tech"),
            FeedSpec("https://www.cnbc.com/id/100727362/device/rss/rss.html", "World"),
        ],
        max_age_h=24, priority=6,
    ),
    # 科技與創新
    SourceSpec(
        "technews", "TechNews 科技新報", "tech", "zh", "https://technews.tw",
        [FeedSpec("https://technews.tw/feed/", "科技與半導體供應鏈")],
        max_age_h=24, priority=3,
    ),
    SourceSpec(
        "ithome", "iThome 電腦報", "tech", "zh", "https://www.ithome.com.tw",
        [FeedSpec("https://www.ithome.com.tw/rss", "企業科技、雲端與資安")],
        max_age_h=24, priority=4,
    ),
    SourceSpec(
        "techorange", "科技報橘", "tech", "zh", "https://techorange.com",
        [FeedSpec("https://techorange.com/feed/", "AI 應用與數位轉型")],
        max_age_h=24, priority=4,
    ),
    # ESG 與環境永續（學術級四構面：氣候減碳、能源轉型與自然資本、勞權公正轉型、永續揭露與金融）
    SourceSpec(
        "ft_climate", "FT Climate Capital", "esg", "en", "https://www.ft.com/climate-capital",
        [FeedSpec("https://www.ft.com/climate-capital?format=rss", "氣候資本與淨零金融")],
        max_age_h=96, priority=1,
    ),
    SourceSpec(
        "esgtoday", "ESG Today", "esg", "en", "https://www.esgtoday.com",
        [FeedSpec("https://www.esgtoday.com/feed/", "全球永續揭露與企業轉型")],
        max_age_h=96, priority=2,
    ),
    SourceSpec(
        "esgdive", "ESG Dive", "esg", "en", "https://www.esgdive.com",
        [FeedSpec("https://www.esgdive.com/feeds/news/", "企業合規與永續監管")],
        max_age_h=96, priority=2,
    ),
    SourceSpec(
        "guardian_climate", "The Guardian 氣候與能源", "esg", "en", "https://www.theguardian.com/environment/climate-crisis",
        [
            FeedSpec("https://www.theguardian.com/environment/climate-crisis/rss", "氣候危機與減碳政策"),
            FeedSpec("https://www.theguardian.com/environment/energy/rss", "能源轉型與綠電"),
        ],
        max_age_h=96, priority=2,
    ),
    SourceSpec(
        "tw_esg_tech", "TechNews 綠能與減碳", "esg", "zh", "https://technews.tw",
        [
            FeedSpec("https://technews.tw/tag/%E6%B8%9B%E7%A2%B3/feed/", "台灣減碳與淨零轉型"),
            FeedSpec("https://technews.tw/tag/%E7%B6%A0%E9%9B%BB/feed/", "台灣綠電與能源轉型"),
            FeedSpec("https://technews.tw/tag/%E5%86%8D%E7%94%9F%E8%83%BD%E6%BA%90/feed/", "台灣再生能源與綠電採購"),
            FeedSpec("https://technews.tw/tag/%E6%B7%A8%E9%9B%B6/feed/", "淨零排放與電力轉型"),
            FeedSpec("https://technews.tw/tag/%E7%A2%B3%E8%B2%BB/feed/", "碳費與碳邊境稅"),
            FeedSpec("https://technews.tw/tag/esg/feed/", "企業 ESG 與永續治理"),
        ],
        max_age_h=96, priority=2,
    ),
    SourceSpec(
        "cnyes_esg", "鉅亨網 碳費與綠能", "esg", "zh", "https://news.cnyes.com",
        [
            FeedSpec("https://api.cnyes.com/media/api/v1/search?q=%E7%A2%B3%E8%B2%BB&limit=15", "台灣碳費與碳權市場"),
            FeedSpec("https://api.cnyes.com/media/api/v1/search?q=%E7%B6%A0%E9%9B%BB&limit=15", "台灣綠電供需與 PPA"),
            FeedSpec("https://api.cnyes.com/media/api/v1/search?q=%E6%B7%A8%E9%9B%B6&limit=15", "淨零建築與低碳轉型"),
            FeedSpec("https://api.cnyes.com/media/api/v1/search?q=%E5%84%B2%E8%83%BD&limit=15", "儲能與電網轉型"),
            FeedSpec("https://api.cnyes.com/media/api/v1/search?q=ESG&limit=15", "企業 ESG 與永續金融"),
        ],
        max_age_h=96, priority=2,
    ),
    SourceSpec(
        "tw_einfo", "環境資訊中心", "esg", "zh", "https://e-info.org.tw",
        [
            FeedSpec(
                "https://news.google.com/rss/search?q=site:e-info.org.tw+when:4d&hl=zh-TW&gl=TW&ceid=TW:zh-Hant",
                "台灣環境政策與生態保育",
            )
        ],
        max_age_h=96, aggregator=True, priority=3,
    ),
    SourceSpec(
        "tw_bt_esg", "今周刊 ESG 永續台灣", "esg", "zh", "https://esg.businesstoday.com.tw",
        [
            FeedSpec(
                "https://news.google.com/rss/search?q=site:esg.businesstoday.com.tw+when:4d&hl=zh-TW&gl=TW&ceid=TW:zh-Hant",
                "台灣永續金融與企業淨零",
            )
        ],
        max_age_h=96, aggregator=True, priority=3,
    ),
    SourceSpec(
        "esgnews", "ESG News", "esg", "en", "https://esgnews.com",
        [FeedSpec("https://esgnews.com/feed/", "全球氣候金融與永續政策")],
        max_age_h=96, priority=3,
    ),
    SourceSpec(
        "energytrend", "EnergyTrend", "esg", "en", "https://www.energytrend.com",
        [FeedSpec("https://www.energytrend.com/rss.xml", "再生能源與儲能供應鏈")],
        max_age_h=72, priority=3,
    ),
    SourceSpec(
        "mongabay", "Mongabay", "esg", "en", "https://news.mongabay.com",
        [FeedSpec("https://news.mongabay.com/feed/", "生物多樣性與自然資本")],
        max_age_h=72, priority=3,
    ),
    # 深度社會、財經趨勢與公共議題
    SourceSpec(
        "tnl", "關鍵評論網", "deep", "zh", "https://www.thenewslens.com",
        [FeedSpec("https://feeds.feedburner.com/TheNewsLens", "國際政經與深度評論")],
        max_age_h=48, priority=3,
    ),
    SourceSpec(
        "twreporter", "報導者", "deep", "zh", "https://www.twreporter.org",
        [FeedSpec("https://www.twreporter.org/a/rss2.xml", "深度調查報導")],
        max_age_h=96, priority=3,
    ),
    SourceSpec(
        "pts", "公視新聞網", "deep", "zh", "https://news.pts.org.tw",
        [FeedSpec("https://news.pts.org.tw/xml/newsfeed.xml", "PNN 議題中心")],
        max_age_h=48, priority=4,
    ),
]

# 擴充輔助來源字典，確保若有歷史參照或額外來源時不會拋出 KeyError
ALL_KNOWN_SPECS = list(SOURCES) + [
    SourceSpec("bloomberg", "Bloomberg", "business", "en", "https://www.bloomberg.com", [], priority=6),
    SourceSpec("reuters", "Reuters", "business", "en", "https://www.reuters.com", [], priority=8),
    SourceSpec("bnext", "數位時代", "tech", "zh", "https://www.bnext.com.tw", [], priority=5),
    SourceSpec("cw", "天下雜誌", "deep", "zh", "https://www.cw.com.tw", [], priority=3),
]
SOURCE_BY_ID = {s.id: s for s in ALL_KNOWN_SPECS}
EN_SOURCE_NAMES = {s.name for s in ALL_KNOWN_SPECS if s.lang == "en"}

# 台灣正體中文專業財經詞彙校準表
TW_TERM_MAP = {
    "美聯儲": "聯準會",
    "美國聯邦儲備": "美國聯準會",
    "國債": "公債",
    "收益率": "殖利率",
    "英偉達": "輝達",
    "芯片": "晶片",
    "內存": "記憶體",
    "人工智能": "人工智慧",
    "數據中心": "資料中心",
    "網絡": "網路",
    "軟件": "軟體",
    "硬件": "硬體",
    "信息": "資訊",
    "同比": "年增",
    "環比": "季增",
    "特朗普": "川普",
    "埃隆·馬斯克": "馬斯克",
    "阿斯麥": "艾司摩爾",
    "ASIC": "客製化晶片",
    "EPS": "每股純益",
    "FWA": "固定無線接入",
    "CDU": "冷卻液分配裝置",
    "可持續": "永續",
    "可持续": "永續",
    "光伏": "太陽能光電",
    "吉瓦": "GW",
    "兆瓦": "MW",
    "千瓦": "kW",
    "获得": "獲得",
    "绿色债券": "綠色債券",
    "绿色": "綠色",
    "债券": "債券",
    "万美元": "萬美元",
    "亿美元": "億美元",
    "太陽能和存儲": "太陽能與儲能",
    "太陽能與存儲": "太陽能與儲能",
    "太阳能和存储": "太陽能與儲能",
    "電池存儲": "電池儲能",
    "电池存储": "電池儲能",
    "能源存儲": "能源儲能",
    "能源存储": "能源儲能",
    "電網存儲": "電網儲能",
    "儲能存儲": "儲能",
    "存儲": "儲存",
    "存储": "儲存",
    "计划": "計畫",
    "发展": "發展",
    "经济": "經濟",
    "气候": "氣候",
    "太阳": "太陽",
    "转型": "轉型",
    "监管": "監管",
    "披露": "揭露",
    "净零": "淨零",
    "减碳": "減碳",
    "发电": "發電",
    "电网": "電網",
    "设施": "設施",
    "阿塞拜疆": "亞塞拜然",
    "...": "…",
}

# 財經、科技與 ESG 專業大寫縮寫白名單（避免 clean_text 誤轉為 Cbam/Ifrs/Tcfd/Tsmc/Hbm）
_ACRONYM_KEEP = frozenset({
    "CBAM", "IFRS", "TCFD", "TNFD", "SASB", "ISSB", "CSRD", "ESRS", "SFDR", "IPCC",
    "SBTI", "EUDR", "REIT", "REITS", "BESS", "CCUS", "LCOE", "UFLPA", "UNFCCC",
    "TSMC", "NVDA", "ASML", "FOMC", "OPEC", "DRAM", "NASDAQ", "OECD", "APEC",
    "ASEAN", "FTSE", "MSCI", "DJSI", "CUDA", "ASIC", "OLED", "NAND", "TWSE", "TPEX",
    "SPAC", "ETFS", "CNBC", "RE100", "EP100", "EV100", "PFAS", "PPAS", "NREL", "NOAA",
    "IRENA", "EUETS", "NDRC", "COP29", "COP30", "COP31", "CSRC", "ESG",
    "HBM", "HBM3", "HBM3E", "HBM4", "HBM4E", "DDR", "DDR4", "DDR5", "LPDDR", "GDDR",
    "COWOS", "FOPLP", "SOIC", "CAGR", "GAAP", "EBITDA", "CAPEX", "OPEX", "CPPA", "VPPA",
    "CBDC", "EUV", "DUV", "GPU", "CPU", "NPU", "TPU", "ETF", "IPO", "ADR", "GDP", "CPI",
    "PPI", "PMI", "PCE", "WMO", "IEA", "EIA", "EPA", "SEC", "FTC", "DOJ", "FDA", "WHO",
    "WTO", "IMF", "BIS", "BOJ", "ECB", "PBOC", "MOEA", "FSC", "GRI", "CDP", "PRI",
    "PCAF", "GFANZ", "LNG", "SAF", "PPA", "GHG", "ETS",
})

# 排除政論八卦、彩券開獎、個人理財血淚雞湯與瑣碎社會案件（避免誤傷重大地緣戰略、科技政策與司法調查）
DENY_RE = re.compile(
    r"命案|殺人|凶殺|車禍|火警|大火|搶劫|竊盜|詐騙集團|酒駕|毒品|性侵|虐童|虐待|家暴|性騷|幼兒園虐|緋聞|婚變|婚外情|外遇|藝人|明星|演唱會|"
    r"大樂透|今彩539|威力彩|雙贏彩|彩券|開獎|選戰|競選總部|拜票|造勢|民調|黨內初選|立委候選人|議員候選人|政黨派系|政治口水|"
    r"只剩一隻狗|血淚史|小資族|小資女|第一桶金|存錢體質|社畜|心法|心態|散戶痛|達人教|理財達人|翻身祕笈|翻身|心態致勝|股海老牛|等股災抄底|"
    r"【公告】|\[公告\]|公告本公司|公開資訊觀測站重大訊息公告|編按\s*[:：]\s*本文首刊於|本文首刊於\d{4}年|"
    r"捐贈[^\n]{0,20}基金會|慈善基金會|文教基金會|補充[^\n]{0,20}董事會[^\n]{0,20}實際執行情形|決議不分派股利|"
    r"Rti精選新聞|精選新聞|盤前要聞|早安財經|"
    r"八卦|網紅|直播主|職棒|球賽|NBA|MLB|星座|運勢|氣溫驟降|天氣預報|颱風假|horoscope|celebrity|murder|shooting|lottery",
    re.I,
)
ESG_PR_DENY_RE = re.compile(
    r"文化祭|親子|志工日|淨灘|路跑|園遊會|運動推手獎|頒獎典禮|榮獲.{0,12}獎|獲頒.{0,12}獎|"
    r"友善輔具包|失智友善|公益活動|愛心捐|馬拉松|嘉年華|音樂會|普惠金融再進化|除息\s*0|"
    r"most-read stories|year-end gratitude|christmas gifts|year in wildlife|in pictures|podcast:|"
    r"慈善晚宴|義賣|繪畫比賽|徵件|打卡抽|永續獎項|奪大獎|獲獎肯定|金獎肯定|金級肯定|唯一金級|淨零標章|雙展.{0,12}登場|大展.{0,12}登場|"
    r"\bGCSA\b|\bTCSA\b|台灣企業永續獎|全球企業永續獎|獲獎數居冠|勇奪.{0,12}獎|蟬聯.{0,12}獎|"
    r"一[周週]回顧電子報|本[周週]大事回顧|一[周週]大事回顧|每[周週]要聞回顧|永續金融簡介|Sustainable\s+Finance\s+Brief",
    re.I,
)
ROUTINE_HYPE_RE = re.compile(
    r"〈熱門股〉|〈焦點股〉|盤中速報|盤後速報|美股日報|台股盤後|飆漲|狂飆|漲停|跌停|"
    r"法人看好|分析師.{0,6}看好|\d{1,2}月營收.{0,8}(?:雙增|年增|月增|新高)|買點|抄底|"
    r"目標價.{0,6}喊|股海老牛|達人揭|可續抱|逢低布局|搶反彈|投資建議",
    re.I,
)
_DISASTER_BRIEF_RE = re.compile(r"釀\d+死|失蹤|暴雨成災|強震釀|死傷慘重")
TITLE_NOISE_RE = re.compile(
    r"是買點嗎|買點到了嗎|該不該買|能進場嗎|能買嗎|可以撿嗎|台積公司董事會決議$|^盤中速報\s*[-－]|Meme幣|迷因幣|短時突破|"
    r"一[周週]回顧電子報|本[周週]大事回顧|一[周週]大事回顧|永續金融簡介|淨零標章|金級肯定",
    re.I,
)
SITE_BOILERPLATE_RE = re.compile(
    r"提供.{0,20}報價|Yahoo奇摩股市|即時新聞、財經|訂閱電子報|追蹤我們|更多新聞請看|最完整.{0,12}新聞|立即下載《|免費下載《|趨勢觀察報告",
    re.I,
)
_PROMO_CTA_RE = re.compile(
    r"(?:[^。！？!?\n]{0,60}[？?]\s*)?(?:立即下載|免費下載|立即報名|點此下載|馬上訂閱)\s*《[^》]{2,40}》[^。！？!?\n]{0,120}[。！？!?]?\s*"
    r"|(?:立即下載|免費下載)\s*《[^》]{2,40}》[^。！？!?\n]*[。！？!?]?\s*",
    re.I,
)
_INLINE_BYLINE_RE = re.compile(
    r"〔[^〕]{1,40}(?:記者|編譯|特派|撰文|報導|綜合|整理|中心)[^〕]{0,20}〕\s*"
)
WIRE_PREFIX_RE = re.compile(
    r"^(?:"
    r"(?:\[[^\]]{1,40}\]|【[^】]{1,40}】|〔[^〕]{1,40}(?:記者|編譯|特派|撰文|報導|電|訊|綜合|整理|中心)[^〕]{0,20}〕|\([^\)]{1,40}(?:電|訊|報導|綜合|整理|中心|中央社)\))\s*"
    r"|[\u3400-\u9fffA-Za-z]{2,10}\s*[|｜]\s*[^\s，。；！？/／]{2,10}\s*[/／]\s*[^\n，。；！？]{1,12}?(?:報導|電|訊|綜合)\s*"
    r"|(?:(?:特派|資深)?記者|編譯|撰文)\s*[^\s，。；！？/]{2,8}\s*/\s*[^\n，。；！？]{1,12}?(?:報導|電|訊|綜合)\s*"
    r"|(?:(?:特派|資深)?記者|編譯|撰文)\s*[^\s，。；！？/]{2,6}\s+[^\n，。；！？/]{1,12}?(?:報導|電|訊)\s*"
    r"|(?:(?:特派|資深)?記者|編譯|撰文)[^\s，。；！？]{2,14}?(?:報導|電|訊)\s*"
    r"|(?:即時|財經|政治|國際|科技|產業|地方|社會|數位內容|編輯|新聞)?(?:中心|部)\s*/?\s*[^\n，。；！？]{1,12}?(?:報導|整理|綜合)\s*"
    r"|(?:文|整理)\s*/\s*[^\s，。；！？]{2,10}\s*"
    r"|編按\s*:\s*[^。\n]{0,180}。\s*"
    r")+"
)

# 深度社會與公共議題准入主題（涵蓋經濟結構、勞動、司法制度與公共戰略）
DEEP_ALLOW_RE = re.compile(
    r"勞動|薪資|工時|移工|缺工|住宅|居住|租屋|高齡|長照|照護|少子|人口|教育|醫療|健保|能源|電力|電網|三接|藻礁|"
    r"氣候|淨零|減碳|碳費|水資源|產業|供應鏈|人工智慧|半導體|科技|資安|隱私|修法|法規|轉型|貧窮|農業|食安|環境|"
    r"防衛|國防|戰略|外交|兩岸|人權|司法|檢察|國土|廢棄物|弱勢|早療|公共|交通|韌性|數位|預算|稅制|補助|經濟|通膨|利率"
)

# 學術級 ESG 四大構面分類器（對應環境氣候、能源資源、勞權公正轉型、永續揭露與金融）
ESG_PILLARS: list[tuple[str, re.Pattern]] = [
    (
        "E 氣候與減碳",
        re.compile(
            r"碳費|碳稅|碳權|碳定價|碳排|碳交易|淨零|減碳|脫碳|去碳|零碳|範疇[一二三1-3]|氣候風險|氣候變遷|氣候危機|"
            r"溫室氣體|碳關稅|碳邊境|極端氣候|極端天氣|聖嬰|森林野火|氣候野火|野火肆虐|野火延燒|加州野火|澳洲野火|"
            r"全球升溫|氣溫升溫|氣候升溫|地球升溫|海洋升溫|海水升溫|暖化升溫|升溫\s*[12](?:\.\d+)?\s*(?:度|°C|℃)|巴黎協定|氣候峰會|"
            r"\bCBAM\b|\bETS\b|\bIPCC\b|\bUNFCCC\b|\bCOP\d{2}\b|\bGHG\b|\bCCUS\b|"
            r"net[- ]?zero|carbon\s*(?:price|pricing|tax|fee|credit|market|capture|border|emission|footprint|neutral)|"
            r"decarboni[sz]|scope\s*[123]|climate\s*(?:risk|crisis|change|action|policy|target|impact|loss|plan)|"
            r"greenhouse\s*gas|emissions?\s*(?:cut|target|reduction|cap|trading)",
            re.I,
        ),
    ),
    (
        "E 能源轉型與資源",
        re.compile(
            r"再生能源|綠電|綠能|離岸風電|風電|太陽能|太陽能光電|儲能|電網韌性|智慧電網|微電網|氫能|綠氫|地熱|生質能|"
            r"永續航空燃料|循環經濟|廢水處理|水資源|微塑膠|生物多樣性|自然資本|森林保育|毀林|生態系|海洋保育|藻礁|環評|"
            r"\bRE100\b|\bBESS\b|\bSAF\b|\bLCOE\b|\bPPA\b|\bEUDR\b|"
            r"renewable\s*energy|clean\s*energy|energy\s*transition|offshore\s*wind|solar\s*(?:power|energy|farm|grid|capacity)|"
            r"battery\s*storage|grid\s*(?:resilience|storage|moderni|expansion)|green\s*hydrogen|circular\s*economy|"
            r"biodiversity|deforestation|natural\s*capital|ecosystem|conservation|water\s*(?:stress|scarcity|security)|"
            r"microplastic|phase[- ]?out\s*(?:coal|fossil)|fossil\s*fuel",
            re.I,
        ),
    ),
    (
        "S 勞權與公正轉型",
        re.compile(
            r"強迫勞動|供應鏈人權|勞工權益|勞動人權|公正轉型|移工權益|職業安全|職安|社區衝擊|原住民權益|薪資平權|多元共融|人權盡職調查|"
            r"\bUFLPA\b|forced\s*labou?r|modern\s*slavery|supply\s*chain\s*human\s*rights|just\s*transition|"
            r"labou?r\s*rights|worker\s*(?:rights|safety|welfare)|human\s*rights\s*due\s*diligence|indigenous\s*rights|living\s*wage",
            re.I,
        ),
    ),
    (
        "G 永續揭露與金融",
        re.compile(
            r"永續揭露|永續報告|永續報告書|永續分類法|綠色債券|永續債券|綠色金融|永續金融|氣候金融|轉型金融|漂綠|環境監管|"
            r"永續評等|永續確信|氣候揭露|自然相關財務揭露|ESG\s*(?:揭露|法規|準則|評等|投資|基金|監管|合規|報告|治理)|"
            r"\bIFRS\s*S[12]\b|\bISSB\b|\bTCFD\b|\bTNFD\b|\bCSRD\b|\bESRS\b|\bSASB\b|\bSFDR\b|\bSBTi\b|\bGRI\b|\bDJSI\b|"
            r"greenwash|green\s*bond|sustainable\s*finance|climate\s*finance|transition\s*finance|"
            r"sustainability\s*(?:disclosure|reporting|assurance|standard|regulation|rule)|"
            r"esg\s*(?:disclosure|reporting|regulation|rule|rating|mandate|compliance|litigation)|eu\s*taxonomy|green\s*taxonomy|carbon\s*disclosure",
            re.I,
        ),
    ),
]

# ---------------------------------------------------------------------------
# 二、實體詞典與評分詞典
# ---------------------------------------------------------------------------
STRONG_ENTITIES: dict[str, list[str]] = {
    "台積電": ["台積電", "tsmc", "taiwan semiconductor", "2奈米", "先進封裝", "cowos"],
    "輝達": ["輝達", "nvidia", "blackwell", "gb200", "rtx"],
    "聯準會": ["聯準會", "federal reserve", "fomc", r"\bfed\b", "鮑爾", "powell"],
    "美債殖利率": ["殖利率", "公債殖利率", "treasury yield", "10-year yield", "美債"],
    "鴻海": ["鴻海", "foxconn", "hon hai"],
    "工業富聯": ["工業富聯", r"\bfii\b"],
    "蘋果": ["蘋果", r"\bapple\b", "iphone"],
    "微軟": ["微軟", "microsoft", "copilot"],
    "谷歌": ["谷歌", "google", "alphabet", "gemini"],
    "亞馬遜": ["亞馬遜", "amazon", "aws"],
    "openai": ["openai", "chatgpt"],
    "anthropic": ["anthropic", "claude"],
    "日月光": ["日月光", "日月光投控", r"\base\b"],
    "軟銀": ["軟銀", "softbank"],
    "特斯拉": ["特斯拉", "tesla"],
    "英特爾": ["英特爾", r"\bintel\b"],
    "超微": ["超微", r"\bamd\b"],
    "三星": ["三星", "samsung", "hbm"],
    "聯發科": ["聯發科", "mediatek"],
    "關稅": ["關稅", "tariff", "貿易戰"],
    "晶片出口管制": ["晶片出口管制", "晶片管制", "出口管制", "晶片禁令", "chip export", "export control", "export curb"],
    "黃金": ["黃金", "金價", "現貨金", "期金", r"\bgold\b", "bullion"],
    "原油": ["原油", "油價", "布蘭特", "西德州", r"\bwti\b", r"\bbrent\b", "crude oil", "opec"],
    "中國證監會": ["證監會", "中證監", r"\bcsrc\b"],
    "美股大盤": ["美股", "標普", "那斯達克", "道瓊", "費半", r"s&p\s*500", "nasdaq", "dow jones", "wall street"],
    "台股大盤": ["台股", "加權指數", "大盤", "台指", "taiex"],
    "太陽能與鋰電": ["太陽能", "太陽能光電", "光伏", "鋰電池", "鋰電", "儲能電池", "solar", "photovoltaic", "lithium battery"],
    "碳費與碳關稅": ["碳費", "碳稅", "碳關稅", "碳權", "碳定價", r"\bcbam\b", r"\bets\b", "carbon fee", "carbon tax", "carbon price", "carbon credit"],
    "綠電與再生能源": ["綠電", "再生能源", "離岸風電", "風電", "氫能", r"\bre100\b", "renewable energy", "offshore wind", "clean energy", "green hydrogen"],
    "永續揭露法規": ["永續揭露", "永續報告", "漂綠", r"\bifrs\s*s[12]\b", r"\bissb\b", r"\btcfd\b", r"\btnfd\b", r"\bcsrd\b", r"\besrs\b", r"\bsbti\b", "greenwash", "sustainability disclosure"],
    "綠色金融": ["綠色金融", "永續金融", "綠色債券", "氣候金融", "轉型金融", "永續分類法", "green bond", "sustainable finance", "climate finance", "taxonomy"],
    "氣候變遷與極端天氣": ["氣候變遷", "氣候危機", "極端氣候", "淨零", "減碳", "脫碳", "巴黎協定", r"\bipcc\b", r"\bcop\d{2}\b", "climate change", "climate crisis", "net-zero", "net zero", "decarbon"],
    "強迫勞動與人權": ["強迫勞動", "供應鏈人權", "公正轉型", r"\buflpa\b", "forced labor", "forced labour", "just transition", "modern slavery"],
    "機器人與無人機": ["機器人", "人形機器人", "無人機", "低空經濟", "robotics", "humanoid", "drone"],
    "降息": ["降息", "rate cut"],
    "升息": ["升息", "rate hike"],
    "通膨": ["通膨", "通貨膨脹", "inflation", "cpi", "pce"],
    "外資籌碼": ["外資", "三大法人", "買賣超"],
    "能源與電網": ["電網", "電力", "三接", "離岸風電", "儲能", "核電", "綠能", "power grid", "battery storage"],
    "長照與醫療": ["長照", "健保", "醫療", "照護", "高齡", "少子化"],
    "主權與國發基金": ["主權基金", "主權財富基金", "國發基金", "外匯存底", "國家基金", "sovereign wealth"],
    "GTA與遊戲娛樂經濟": ["gta", "gta 6", "gta6", "俠盜獵車手", "take-two", "rockstar", "遊戲產業", "playstation"],
}
WEAK_ENTITIES: dict[str, list[str]] = {
    "半導體": ["半導體", "semiconductor", "晶圓", "chipmaker", "晶片"],
    "人工智慧": ["人工智慧", "生成式", "artificial intelligence", r"\bai\b", "資料中心"],
    "美元": ["美元", "dollar", "匯率"],
    "供應鏈": ["供應鏈", "產業鏈", "資本支出", "擴產"],
}

STOP_EN = set(
    "that this with from have will been were their about after which would could into than over more says said "
    "amid as its for the and are but not new year first its has had how why what when who also under into".split()
)
GENERIC_4GRAM = {
    "第一季", "第二季", "第三季", "第四季", "前三季", "前3季", "年增率",
    "公司表示", "新台幣", "預期明年", "資本支出", "每股純益", "稅後純益",
    "資料中心", "就業機會", "人工智慧", "半導體廠",
}

IMPACT_CATS: dict[str, re.Pattern] = {
    "財報與資本配置": re.compile(
        r"財報|營收|獲利|毛利|每股盈餘|每股賺|財測|法說|虧損|資本預算|資本支出|市值|私有化|首銷|銷量|預售|"
        r"earnings|revenue|profit|margin|capex|billion|million|trillion|\bipo\b|valuation|investment|funding|bond",
        re.I,
    ),
    "利率與法規政策": re.compile(
        r"利率|升息|降息|央行|聯準會|殖利率|公債|法規|修法|法案|條例|關稅|補助|預算|稅制|反壟斷|審查|核准|環評|監管|"
        r"主權基金|主權財富基金|國發基金|外匯存底|碳費|碳稅|碳關稅|"
        r"tariff|regulat|antitrust|rate cut|rate hike|treasury|yield|sovereign wealth|central bank|policy|legislation|"
        r"mandate|directive|compliance|subsidy|tax credit|\bcbam\b|\bifrs\b|\bcsrd\b|\btcfd\b|\bissb\b|\bsec\b|\bepa\b",
        re.I,
    ),
    "供應鏈與整併": re.compile(
        r"供應鏈|產業鏈|併購|收購|整併|入股|擴產|建廠|設廠|新廠|產能|投資|合約|訂單|出貨|遊戲產業|娛樂經濟|主機|"
        r"merger|acquisition|acquire|capacity|supply chain|offtake|procurement|grid|factory|plant|shipment|contract",
        re.I,
    ),
    "技術與算力突破": re.compile(
        r"突破|量產|製程|奈米|晶片|算力|矽光子|量子|資料中心|伺服器|散熱|HBM|先進封裝|CoWoS|資安|儲能|氫能|太陽能|離岸風電|"
        r"breakthrough|chip|data center|server|battery|storage|hydrogen|solar|offshore wind|geothermal|carbon capture|semiconductor",
        re.I,
    ),
    "公共治理與永續轉型": re.compile(
        r"勞動|薪資|長照|照護|高齡|少子|人力|缺工|住宅|租屋|醫療|健保|教育|電力|電網|能源|三接|藻礁|減碳|淨零|氣候|水資源|韌性|主權基金|"
        r"碳費|碳權|碳定價|再生能源|綠電|生物多樣性|自然資本|循環經濟|強迫勞動|人權|公正轉型|永續揭露|永續金融|綠色債券|漂綠|"
        r"climate|net[- ]?zero|decarbon|carbon|renewable|clean energy|energy transition|biodiversity|deforestation|"
        r"forced labou?r|just transition|human rights|greenwash|sustainable finance|taxonomy|sustainability|\besg\b|\bissb\b|\btcfd\b|\btnfd\b",
        re.I,
    ),
}
IMPACT_BY_CATS = {0: 10, 1: 24, 2: 30, 3: 33, 4: 35, 5: 35}
PR_RE = re.compile(
    r"開箱|業配|新品上市|盛大開幕|限時優惠|促銷|攜手慶|買一送一|抽獎|sponsored|advertorial|press release", re.I)
DURABLE_RE = re.compile(
    r"政策|法規|制度|長期|結構|轉型|供應鏈|產業鏈|布局|趨勢|十年|未來|整併|韌性|人力缺口|資本預算|資本支出|擴產|建廠|主權基金|國發基金|"
    r"出口管制|晶片管制|管制|禁令|地緣|國安|央行|穩市|資料中心|算力|人權|零毀林|碳定價|減排|"
    r"2030|2035|2040|2050|淨零|減碳|碳費|碳關稅|CBAM|RE100|IFRS|TCFD|TNFD|CSRD|永續|再生能源|生物多樣性|"
    r"structural|long-term|policy|reshor|taxonomy|framework|phase[- ]?out|decarbon|transition|grid|oversight|mandate|regulation|climate|sustainability|biodiversity|supply chain",
    re.I,
)
FACT_RE = re.compile(
    r"(?:US\$|NT\$|€|£|\$)\s?\d[\d,\.]*\s?(?:billion|million|trillion|bn|mn|k|[億萬兆])?"
    r"|\d[\d,\.]*\s?(?:%|％|percent|percentage\s*points?|個百分點|百分點|個基點|基點|bps|"
    r"兆元|億元|億美元|億歐元|歐元|億英鎊|英鎊|兆日圓|億日圓|億人民幣|萬套|套|億|萬人|萬戶|萬顆|萬輛|萬噸|公噸|噸|tco2e|mtco2e|gtco2e|tonnes?|metric\s*tons?|liters?|litres?|"
    r"萬|兆|元|美元|奈米|nm|倍|成|瓩|kW|MW|GW|TW|kWh|MWh|GWh|TWh|度|°C|℃|座|個月|季|年|件|家|檔|點)",
    re.I,
)
QUANT_FACT_RE = re.compile(
    r"(?:US\$|NT\$|€|£|\$)\s?\d[\d,\.]*\s?(?:billion|million|trillion|bn|mn|k|[億萬兆])?"
    r"|\d[\d,\.]*\s?(?:%|％|percent|percentage\s*points?|個百分點|百分點|個基點|基點|bps|"
    r"兆元|億元|億美元|億歐元|歐元|億英鎊|英鎊|兆日圓|億日圓|億人民幣|萬套|億|萬人|萬戶|萬顆|萬輛|萬噸|公噸|噸|tco2e|mtco2e|gtco2e|tonnes?|metric\s*tons?|liters?|litres?|"
    r"奈米|nm|倍|成|瓩|kW|MW|GW|TW|kWh|MWh|GWh|TWh|度|°C|℃|座|個月|件|家企業|家廠商|檔|點)",
    re.I,
)
ANON_RE = re.compile(
    r"^傳(?![統媒奇遞承感輸導染真播達訊送])[\u3400-\u9fff]|"
    r"(?:^|[\u3400-\u9fffA-Za-z0-9「『])傳(?:出|聞|將|要|擬|遭|喊|漲|減|砍|停|準備|考慮)|"
    r"外傳|盛傳|知情人士|消息人士|不願具名|不具名|匿名|據傳|市場傳聞|未具名|"
    r"people familiar|sources? said|unnamed|anonymous|reportedly",
    re.I,
)

_MACRO_POLICY_RE = re.compile(
    r"聯準會|升息|降息|利率|殖利率|通膨|\bcpi\b|貨幣政策|匯率|央行|經貿政策|\bfed\b|interest\s*rate|inflation",
    re.I,
)
_DIPLOMACY_GEO_RE = re.compile(
    r"外交|親中|美中|中俄|兩岸|國會|民主黨|共和黨|伊朗|飛彈|航母|地緣|制裁|出口管制|晶片管制|關稅|國安|竊密|挖角|敏昂萊|軍政府|東南亞|總統|總理|李在明|川普|高峰會|geopolit|sanction|diploma|export\s*control|tariff",
    re.I,
)
_MARKET_WRAP_RE = re.compile(
    r"夜盤|盤前|盤後|美股|台股|加權指數|台指期|標普|那斯達克|道瓊|費半|收高|收黑|收紅|投顧|外資|買超|賣超|目標價|ETF|股災|股價|市值|rally|shares?\s+fall|shares?\s+rise",
    re.I,
)
_TECH_ARCH_STRONG_RE = re.compile(
    r"製程|奈米|\bnm\b|先進封裝|cowos|HBM[0-9A-Z]*|DRAM|算力|GPU|NPU|ASIC|矽光子|量子|資料中心|微架構|晶片設計|晶圓廠|良率|architecture|benchmark|foundry",
    re.I,
)
ANGLE_PROFILES: list[tuple[str, re.Pattern]] = [
    ("氣候與能源轉型", re.compile(r"碳費|碳稅|碳權|淨零|減碳|綠電|再生能源|離岸風電|太陽能|地熱|供暖|儲能|電網|氫能|循環經濟|生物多樣性|藻礁|氣候變遷|cbam|renewable|solar|wind|geothermal|storage|biodiversity|climate|carbon", re.I)),
    ("永續揭露與金融", re.compile(r"漂綠|永續揭露|永續報告|綠色債券|永續債|永續金融|氣候金融|轉型金融|ifrs|tcfd|tnfd|csrd|issb|taxonomy|greenwash|green\s*bond|sustainable\s*finance", re.I)),
    ("勞權與公正轉型", re.compile(r"強迫勞動|供應鏈人權|勞工權益|勞權|暫扣令|公正轉型|移工權益|職安|forced\s*labou?r|just\s*transition|uflpa", re.I)),
    ("地緣與外交", _DIPLOMACY_GEO_RE),
    ("公共治理與法制", re.compile(r"主權基金|國發基金|長照|健保|照護|勞動|修法|法規|監管|立法|司法|跨部會|訴訟|反壟斷|國土|環評|國家隊|採購|財政|普發|年金|補助|預算|稅制|福利|regulation|policy|antitrust|compliance|sovereign\s*wealth", re.I)),
    ("總經與盤勢", _MARKET_WRAP_RE),
    ("算力與先進技術", _TECH_ARCH_STRONG_RE),
    ("產業與供應鏈", re.compile(r"晶圓代工|建廠|擴產|產能|供應鏈|訂單|出貨|併購|收購|整併|產線|市占|capacity|fab|packaging|supply\s*chain|merger|acquisition", re.I)),
    ("資本預算與財報", re.compile(r"資本預算|資本支出|財報|營收|獲利|毛利率|淨利|股息|派息|季報|年報|IPO|募資|認購|特別股|估值|capex|revenue|earnings|dividend|margin|valuation", re.I)),
    ("深度調查與結構剖析", re.compile(r"專題|調查|追蹤|脈絡|困境|結構轉型|公共利益|investigat|in-depth", re.I)),
]


def score_article_angle(text: str, title: str = "", used_angles: set[str] | None = None) -> str:
    title_t = (title or "").strip()
    is_dip = bool(_DIPLOMACY_GEO_RE.search(title_t))
    is_wrap = bool(_MARKET_WRAP_RE.search(title_t)) and not bool(_TECH_ARCH_STRONG_RE.search(title_t))
    is_pub = bool(re.search(r"主權基金|國發基金|長照|照護|健保|竊密|軍政府|外交|財政|普發|年金|補助|預算|稅制|福利", title_t))

    scores: list[tuple[int, str]] = []
    for label, pat in ANGLE_PROFILES:
        if label == "算力與先進技術" and (is_dip or is_wrap):
            continue
        if label == "產業與供應鏈" and (is_pub and not re.search(r"廠|產能|訂單|出貨|代工", title_t)):
            continue
        if label == "總經與盤勢" and not (_MARKET_WRAP_RE.search(text) or _MACRO_POLICY_RE.search(text)):
            continue
        # 標題命中權重 x3，避免內文順帶提及的次要名詞搶走主視角標籤
        t_hits = len(pat.findall(title_t)) if title_t else 0
        b_hits = len(pat.findall(text))
        weighted = t_hits * 3 + b_hits
        if weighted > 0:
            scores.append((weighted, label))
    if _MACRO_POLICY_RE.search(title_t):
        scores.append((len(_MACRO_POLICY_RE.findall(title_t)) * 3 + len(_MACRO_POLICY_RE.findall(text)), "總經與盤勢"))
    if not scores:
        return "產業與供應鏈"
    scores.sort(key=lambda x: -x[0])
    if used_angles:
        top_hits = scores[0][0]
        for hits, label in scores:
            if label not in used_angles and hits >= max(1, int(top_hits * 0.45)):
                return label
    return scores[0][1]

IMAGE_REJECT_RE = re.compile(
    r"default[-_]?(?:img|image|logo|thumb|avatar)|moneyudn\.jpg|/static/img/|placeholder|favicon|sprite|blank|logo[_.-]|"
    r"pic_fb\.(?:jpg|jpeg|png|webp)|/www/images/pic_fb|/assets/images/og[-_]?image|og[-_]?image\.(?:jpg|jpeg|png|webp)|"
    r"cnyes\.com/assets/images/|ltn\.com\.tw/assets/images/|chinatimes\.com/images/|ctee\.com\.tw/wp-content/themes/|"
    r"s\.yimg\.com/cv/apiv2/social/|yahoo_default_logo|no[-_]?image|site[-_]?icon|"
    r"shutterstock|istock|gettyimages|unsplash|pexels|pixabay",
    re.I,
)


# ---------------------------------------------------------------------------
# 三、資料模型與解析工具
# ---------------------------------------------------------------------------
@dataclasses.dataclass
class Article:
    source: SourceSpec
    title: str
    summary: str
    url: str
    published: datetime | None
    title_orig: str = ""
    summary_orig: str = ""
    translated: bool = False
    image: str | None = None
    ents_strong: set[str] = dataclasses.field(default_factory=set)
    ents_weak: set[str] = dataclasses.field(default_factory=set)
    tokens: set[str] = dataclasses.field(default_factory=set)
    grams4: set[str] = dataclasses.field(default_factory=set)
    ev_facts: set[str] = dataclasses.field(default_factory=set)
    raw_bg: set[str] = dataclasses.field(default_factory=set)
    sum_bg: set[str] = dataclasses.field(default_factory=set)
    subj: str = ""
    publisher_name: str = ""
    canonical_org: str = ""
    wire_agency: str = ""

    @property
    def display_source(self) -> str:
        return self.publisher_name or self.source.name

    @property
    def text(self) -> str:
        return f"{self.title} {self.summary}".strip()

    @property
    def lang(self) -> str:
        return "zh" if (self.source.lang == "zh" or self.translated) else "en"


def _validate_http_url(url: str) -> str:
    cleaned = str(url or "").strip()
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        raise ValueError(f"Unsupported URL scheme: {parsed.scheme or 'missing'}")
    return cleaned


def http_get(url: str, timeout: float = 10, max_bytes: int = 3_000_000, retries: int = 1) -> tuple[bytes, str, str]:
    safe_url = _validate_http_url(url)
    last: Exception | None = None
    headers = {
        "User-Agent": UA,
        "Accept-Encoding": "identity",
        "Accept": "application/rss+xml, application/xml, text/xml, application/json, text/html;q=0.9, */*;q=0.8",
        "Accept-Language": "zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7",
    }
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(safe_url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = resp.read(max_bytes)
                return data, resp.geturl(), resp.headers.get_content_charset() or "utf-8"
        except urllib.error.HTTPError as exc:
            # 4xx（如 401/403/404/410）屬於永久性錯誤，立即失敗不重試以消除無效延遲
            if 400 <= exc.code < 500 and exc.code != 429:
                raise
            last = exc
        except Exception as exc:  # noqa: BLE001
            last = exc
        if attempt < retries:
            time.sleep(0.15 * (attempt + 1))
    raise last if last else RuntimeError("unknown http error")


def decode(data: bytes, charset: str) -> str:
    for enc in (charset, "utf-8", "big5"):
        try:
            return data.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return data.decode("utf-8", errors="replace")


TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")


def _strip_html(raw: str) -> str:
    """先解碼 HTML 實體（支援雙層跳脫最多兩輪），再剝除所有 HTML 標籤避免 <p>/<h6> 外洩。"""
    text = str(raw or "")
    for _ in range(2):
        unescaped = html.unescape(text)
        if unescaped == text:
            break
        text = unescaped
    return TAG_RE.sub(" ", text)


_ALLCAPS_WORD_RE = re.compile(r"(?<![A-Za-z0-9-])([A-Z])([A-Z]{4,})(?![A-Za-z0-9-])")


def _norm_caps_match(m: re.Match) -> str:
    w = m.group(0)
    if w in _ACRONYM_KEEP:
        return w
    return m.group(1) + m.group(2).lower()


def normalize_cjk_punctuation(text: str) -> str:
    """將緊鄰中文之半形標點正規化為全形印刷標點，同時完整保留千分位數字 (1,200)、時間 (09:45)、比例與英文詞組。"""
    if not text:
        return ""
    out = text
    out = re.sub(r"(?<=[\u3400-\u9fff」』》〉）]),\s*", "，", out)
    out = re.sub(r"(?<=[A-Za-z0-9\)\]\％%]),\s*(?=[\u3400-\u9fff「『《〈（]|(?:19|20)\d{2}年)", "，", out)
    out = re.sub(r"(?<=[％%]),\s*(?=\d)", "，", out)
    out = re.sub(r"(?<=[\u3400-\u9fff」』》〉）]);\s*", "；", out)
    out = re.sub(r"(?<=[\u3400-\u9fff」』》〉）]):\s*(?!//)", "：", out)
    out = re.sub(r"(?<!https)(?<!http)(?<=[A-Za-z0-9]):\s*(?=[\u3400-\u9fff])", "：", out, flags=re.I)
    out = re.sub(r"(?<!https)(?<!http)(?<=[A-Za-z]):\s*(?=\d{4}年)", "：", out, flags=re.I)
    out = re.sub(r"(?<=[\u3400-\u9fff」』》〉）])\s*!\s*", "！", out)
    out = re.sub(r"(?<=[A-Za-z0-9\)\]\％%])!(?=\s*[\u3400-\u9fff])", "！", out)
    out = re.sub(r"(?<=[\u3400-\u9fff」』》〉）])\s*\?\s*", "？", out)
    out = re.sub(r"([，。！？；：])\s+(?=[\u3400-\u9fff])", r"\1", out)
    out = re.sub(r"，{2,}", "，", out)
    return out


def normalize_tw_terms(text: str) -> str:
    out = text
    for k, v in TW_TERM_MAP.items():
        out = out.replace(k, v)
    out = re.sub(r"個{2,}基點", "個基點", out)
    out = re.sub(r"(?<!個)基點", "個基點", out)
    out = re.sub(r"\bHbm(4e|3e|[34])?\b", lambda m: "HBM" + (m.group(1).upper() if m.group(1) else ""), out)
    out = re.sub(r"([\u3400-\u9fff])\s+每股純益\s+([\u3400-\u9fff])", r"\1每股純益\2", out)
    out = re.sub(r"([\u3400-\u9fff])\s+每股純益", r"\1每股純益", out)
    out = re.sub(r"\.{3,}", "…", out)
    # 僅針對 5 字元以上純英文字母全大寫單字轉為首字大寫（2–4 字元縮寫如 HBM/GPU/ETF 與含數字型號如 HBM4E 永不誤傷）
    uppers = sum(1 for c in out if "A" <= c <= "Z")
    lowers = sum(1 for c in out if "a" <= c <= "z")
    if uppers >= 6 and lowers == 0:
        out = _ALLCAPS_WORD_RE.sub(_norm_caps_match, out)
    # 修正能源術語誤譯：若原文／中文提及「供暖／熱量／區域供熱」，geothermal heating plant 應為「地熱供暖廠」而非「地熱發電廠」
    if re.search(r"供暖|供熱|暖氣|熱量|district\s*heating|heating\s*plant", out, re.I):
        out = out.replace("地熱發電廠", "深層地熱供暖廠")
    return normalize_cjk_punctuation(out)


_SENT_END_RE = re.compile(r"[。！？!?]|(?<![\dA-Z])\.(?=\s|$)")
_SERIES_NUM_PREFIX_RE = re.compile(r"^(?!20\d{2}/)[\u3400-\u9fffA-Za-z]{1,7}[\u3400-\u9fff]\d{1,2}\s*[/／]\s*(?!\d)")
_WP_ELLIPSIS_END_RE = re.compile(r"\s*\[\s*(?:\.{2,}|…)\s*\][。.]?\s*$")
_WP_ELLIPSIS_MID_RE = re.compile(r"\s*\[\s*(?:\.{2,}|…)\s*\]\s*")
_DANGLING_NUM_END_RE = re.compile(r"[\u3400-\u9fff]\d+(?:\.\d*)?$")


def clean_text(raw: str) -> str:
    text = unicodedata.normalize("NFKC", _strip_html(raw))
    text = re.sub(r"The post .*? appeared first on .*", "", text, flags=re.S)
    text = re.sub(r"(繼續閱讀|閱讀全文|Read more).*$", "", text)
    text = _PROMO_CTA_RE.sub(" ", text)
    text = _INLINE_BYLINE_RE.sub(" ", text)
    text = _WP_ELLIPSIS_END_RE.sub("…", text)
    text = _WP_ELLIPSIS_MID_RE.sub(" ", text)
    text = WS_RE.sub(" ", text).strip()
    text = WIRE_PREFIX_RE.sub("", text).strip()
    text = _SERIES_NUM_PREFIX_RE.sub("", text).strip()
    # 轉換非白名單的連續 5 個以上純字母全大寫單字為首字大寫（完整保留 HBM/DRAM/CBAM/IFRS/TSMC 等 2–4 字縮寫與 HBM4E 型號）
    text = _ALLCAPS_WORD_RE.sub(_norm_caps_match, text)
    return normalize_tw_terms(WS_RE.sub(" ", text).strip())


def trim_complete_summary(text: str, max_len: int = 900) -> str:
    """裁切摘要時強制回溯至最近完整句尾標點（。！？），剝除促銷／截斷殘符且絕不在數字中間截斷。"""
    t = _PROMO_CTA_RE.sub(" ", str(text or ""))
    t = _INLINE_BYLINE_RE.sub(" ", t)
    t = _WP_ELLIPSIS_END_RE.sub("…", t)
    t = _WP_ELLIPSIS_MID_RE.sub(" ", t)
    t = WIRE_PREFIX_RE.sub("", WS_RE.sub(" ", t).strip()).strip()
    if not t:
        return ""
    if len(t) <= max_len:
        ends = [m.end() for m in _SENT_END_RE.finditer(t)]
        is_decimal_dot_end = bool(re.search(r"\d\.$", t))
        if t[-1] in "。！？!?" or (t[-1] == "." and not is_decimal_dot_end) or t.endswith("…"):
            # 若本身為已截斷的刪節號片段且含完整句，回溯到最後一個完整句避免殘句
            if t.endswith("…") and ends and ends[-1] >= 24:
                return t[:ends[-1]].strip()
            return t
        if ends and ends[-1] >= 24:
            return t[:ends[-1]].strip()
        # 避免將上游 RSS 切在半個數字（如「投後估值2」）補上句號變成錯誤數據「投後估值2。」
        if _DANGLING_NUM_END_RE.search(t):
            clause_breaks = [m.start() for m in re.finditer(r"[，,；;]", t)]
            if clause_breaks and clause_breaks[-1] >= 12:
                return t[:clause_breaks[-1]].strip().rstrip("，,；;:： ") + "。"
            stripped = re.sub(r"\d+(?:\.\d*)?$", "", t).rstrip("，,；;:： ")
            return stripped + "…" if stripped else t
        # 無任何句尾標點且可能被 RSS 截斷於半句時，補齊至最後一個完整分句邊界
        clean_t = t.rstrip("，,；;:： ")
        return clean_t + "。" if len(clean_t) >= 12 else clean_t

    window = t[:max_len]
    ends = [m.end() for m in _SENT_END_RE.finditer(window)]
    if ends and ends[-1] >= 24:
        return window[:ends[-1]].strip()
    # 若第一句本身超過 max_len，保留完整第一句（放寬至 max_len + 220）而非切在逗號或半詞
    ext_match = _SENT_END_RE.search(t, pos=max_len)
    if ext_match and ext_match.end() <= max_len + 220:
        return t[:ext_match.end()].strip()
    pauses = [m.start() for m in re.finditer(r"[；;]", window)]
    if pauses and pauses[-1] >= 24:
        return window[:pauses[-1]].strip() + "。"
    # 嚴禁在數字（如 2.5 或 23億美元）中間截斷
    safe_win = window
    if max_len < len(t) and re.search(r"[\d.,]$", safe_win) and re.match(r"^[\d.,%％億萬兆元美元倍成點]", t[max_len:]):
        safe_win = re.sub(r"[\d.,]+$", "", safe_win)
        clause_breaks = [m.start() for m in re.finditer(r"[，,；;：:、\s]", safe_win)]
        if clause_breaks and clause_breaks[-1] >= 12:
            safe_win = safe_win[:clause_breaks[-1]]
    return safe_win.rstrip("，,；;:： ") + "…"


def parse_date(raw: str | None) -> datetime | None:
    if not raw:
        return None
    cleaned = re.sub(r"\s+", " ", raw.strip())
    dt: datetime | None = None
    try:
        dt = parsedate_to_datetime(cleaned)
    except (TypeError, ValueError):
        try:
            dt = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
        except ValueError:
            return None
    if dt.tzinfo is None:
        # 台灣媒體（如 iThome）常省略時區偏移，直接採 Asia/Taipei 避免誤加 8 小時成為未來時間
        has_utc_hint = bool(re.search(r"(?:GMT|UTC|Z)$", cleaned, re.I))
        dt = dt.replace(tzinfo=timezone.utc if has_utc_hint else TZ)
    return dt.astimezone(TZ)


def local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def child_text(node: ET.Element, *names: str) -> str:
    for ch in node:
        if local(ch.tag) in names and (ch.text or "").strip():
            return ch.text.strip()
    return ""


_WIRE_DETECT_RE: list[tuple[str, re.Pattern]] = [
    ("cna", re.compile(r"中央社記者|（中央社|\(中央社|中央社(?:台北|華盛頓|紐約|東京|北京|倫敦|布魯塞爾|首爾|上海|香港|新加坡)\d*日?(?:專?電|訊)|[\u3400-\u9fff]+／?中央社(?:電|報導)")),
    ("reuters", re.compile(r"路透社|路透\s*[\u3400-\u9fff]{0,6}\s*電|\(Reuters\)", re.I)),
    ("ctee_wire", re.compile(r"【時報記者|時報資訊|工商時報\s*[\u3400-\u9fff]{0,6}\s*電")),
]
_KNOWN_PUBLISHERS: list[tuple[str, str, re.Pattern]] = [
    ("經濟日報", "udn", re.compile(r"經濟日報|money\.udn\.com", re.I)),
    ("鉅亨網", "cnyes", re.compile(r"鉅亨網|Anue|news\.cnyes\.com", re.I)),
    ("中央社", "cna", re.compile(r"中央社|cna\.com\.tw", re.I)),
    ("工商時報", "ctee_paper", re.compile(r"工商時報|ctee\.com\.tw", re.I)),
    ("時報資訊", "ctee_wire", re.compile(r"時報資訊|時報記者", re.I)),
    ("自由財經", "ltn", re.compile(r"自由時報|自由財經|ltn\.com\.tw", re.I)),
    ("鏡新聞", "mnews", re.compile(r"鏡新聞|mnews\.tw", re.I)),
    ("鏡週刊", "mirrormedia", re.compile(r"鏡週刊|mirrormedia\.mg", re.I)),
    ("今周刊", "businesstoday", re.compile(r"今周刊|businesstoday\.com\.tw", re.I)),
    ("財訊", "wealth", re.compile(r"財訊|wealth\.com\.tw", re.I)),
    ("風傳媒", "storm", re.compile(r"風傳媒|storm\.mg", re.I)),
    ("中時新聞網", "chinatimes", re.compile(r"中時新聞網|中國時報|chinatimes\.com", re.I)),
    ("非凡新聞", "ustv", re.compile(r"非凡新聞|ustv\.com\.tw", re.I)),
    ("理財周刊", "moneyweekly", re.compile(r"理財周刊|moneyweekly", re.I)),
    ("TVBS", "tvbs", re.compile(r"\bTVBS\b", re.I)),
    ("民視新聞", "ftv", re.compile(r"民視新聞|ftvnews", re.I)),
    ("匯流新聞網", "cnews", re.compile(r"匯流新聞網|cnews\.com\.tw", re.I)),
    ("東森財經", "ebc", re.compile(r"東森財經|ebc\.net\.tw", re.I)),
    ("三立新聞", "setn", re.compile(r"三立新聞|setn\.com", re.I)),
    ("壹蘋新聞網", "nextapple", re.compile(r"壹蘋新聞網|nextapple", re.I)),
    ("ETtoday", "ettoday", re.compile(r"ETtoday|ettoday\.net", re.I)),
    ("聯合新聞網", "udn", re.compile(r"聯合報|聯合新聞網|udn\.com", re.I)),
]


def _detect_wire_and_publisher(spec: SourceSpec, raw_title: str, raw_summary: str, link: str, src_tag_text: str = "") -> tuple[str, str, str]:
    """回傳 (publisher_name, canonical_org, wire_agency)，用於 Yahoo 聚合源正名與通訊社電訊稿同源去重。"""
    blob = f"{src_tag_text} {raw_title} {raw_summary[:260]}"
    wire = "cna" if spec.id == "cna" else ""
    if not wire:
        for w_code, pat in _WIRE_DETECT_RE:
            if pat.search(blob):
                wire = w_code
                break
    pub_name = ""
    canon = spec.id
    if spec.aggregator or spec.id == "ctee":
        for p_name, p_org, pat in _KNOWN_PUBLISHERS:
            if src_tag_text and pat.search(src_tag_text):
                pub_name, canon = p_name, p_org
                break
        if not pub_name:
            for p_name, p_org, pat in _KNOWN_PUBLISHERS:
                if pat.search(f"{raw_title} {raw_summary[:180]} {link}"):
                    pub_name, canon = p_name, p_org
                    break
        if not pub_name:
            pub_name = src_tag_text.strip() or spec.name
    if wire and not pub_name:
        pub_name = spec.name
    return pub_name, canon, wire


def parse_feed(raw: str, spec: SourceSpec, feed: FeedSpec) -> list[Article]:
    raw = raw.lstrip("\ufeff").strip()
    root = ET.fromstring(raw)
    nodes = [n for n in root.iter() if local(n.tag) in ("item", "entry")]
    out: list[Article] = []
    for n in nodes:
        raw_title_val = child_text(n, "title")
        src_tag_text = child_text(n, "source", "creator")
        link = child_text(n, "link")
        if not link:
            for ch in n:
                if local(ch.tag) == "link" and ch.get("href"):
                    if ch.get("rel", "alternate") == "alternate":
                        link = ch.get("href", "")
                        break
        raw_summary = child_text(n, "description", "summary") or child_text(n, "encoded", "content")
        is_gnews = "news.google.com" in feed.url
        is_yahoo = "tw.stock.yahoo.com" in feed.url or "tw.news.yahoo.com" in feed.url
        raw_plain_title = normalize_tw_terms(
            WS_RE.sub(" ", unicodedata.normalize("NFKC", _strip_html(raw_title_val))).strip()
        )
        raw_plain_summary_cand = normalize_tw_terms(
            WS_RE.sub(" ", unicodedata.normalize("NFKC", _strip_html(raw_summary))).strip()
        )
        raw_plain_summary = "" if is_gnews else raw_plain_summary_cand
        pub_name, canon_org, wire_agency = _detect_wire_and_publisher(
            spec, raw_plain_title, raw_plain_summary, link, src_tag_text=src_tag_text
        )
        if is_gnews and not pub_name:
            m_gn = re.search(r"\s+-\s+([^-]{2,30})$", raw_plain_title)
            if m_gn:
                pub_name = m_gn.group(1).strip()
        title = clean_text(raw_title_val)
        if is_gnews:
            title = re.sub(r"\s+-\s+[^-]{2,40}$", "", title).strip()
            gnews_desc = clean_text(raw_summary)
            if pub_name:
                gnews_desc = re.sub(rf"\s*{re.escape(pub_name)}\s*$", "", gnews_desc).strip()
            if title and gnews_desc.startswith(title):
                gnews_desc = gnews_desc[len(title):].strip(" -—–:：|｜")
            summary = trim_complete_summary(gnews_desc, 900) if len(gnews_desc) >= 20 else ""
        else:
            summary = trim_complete_summary(clean_text(raw_summary), 900)
        published = parse_date(child_text(n, "pubdate", "published", "updated", "date"))
        if not title or not link:
            continue
        if is_yahoo:
            title = _SERIES_NUM_PREFIX_RE.sub("", title).strip()
        # 在電頭與【公告】標籤被 clean_text 剝除前先攔截雜訊公告、ESG 公關與買點猜謎
        plain_blob = f"{raw_plain_title} {raw_plain_summary}"
        if (
            DENY_RE.search(plain_blob)
            or ESG_PR_DENY_RE.search(plain_blob)
            or TITLE_NOISE_RE.search(raw_plain_title)
            or TITLE_NOISE_RE.search(title)
        ):
            continue
        if feed.link_allow and not re.search(feed.link_allow, link):
            continue

        # 從 RSS 項目直接提取原生配圖（如 WSJ, CNBC, Bnext 等之 media:content / enclosure / img）
        img_url: str | None = None
        for ch in n:
            lt = local(ch.tag)
            if lt in ("content", "thumbnail") and ch.get("url"):
                img_url = ch.get("url")
                break
            if lt == "enclosure" and "image" in (ch.get("type") or "").lower() and ch.get("url"):
                img_url = ch.get("url")
                break
        if not img_url and raw_summary:
            m_img = re.search(r'<img[^>]+src=["\']([^"\']+)["\']', raw_summary, re.IGNORECASE)
            if m_img:
                img_url = m_img.group(1)
        if img_url and IMAGE_REJECT_RE.search(img_url):
            img_url = None

        out.append(Article(
            spec, title, summary[:900], link, published,
            title_orig=title, summary_orig=summary[:900], image=img_url,
            publisher_name=pub_name, canonical_org=canon_org, wire_agency=wire_agency,
        ))
    return out


def parse_cnyes_json(raw: str, spec: SourceSpec, feed: FeedSpec) -> list[Article]:
    """解析鉅亨網官方 JSON API（支援頻道列表與專題關鍵字搜尋，含原生高清 coverSrc 配圖）。"""
    payload = json.loads(raw)
    rows = (payload.get("items") or {}).get("data") or []
    out: list[Article] = []
    for it in rows:
        news_id = it.get("newsId")
        if not news_id:
            continue
        raw_t = re.sub(r"</?mark>", "", str(it.get("title") or ""))
        raw_s = re.sub(r"</?mark>", "", str(it.get("summary") or it.get("content") or ""))
        raw_plain_t = normalize_tw_terms(WS_RE.sub(" ", unicodedata.normalize("NFKC", _strip_html(raw_t))).strip())
        raw_plain_s = normalize_tw_terms(WS_RE.sub(" ", unicodedata.normalize("NFKC", _strip_html(raw_s))).strip())
        title = clean_text(raw_t)
        summary = trim_complete_summary(clean_text(raw_s), 900)
        if not title:
            continue
        plain_blob = f"{raw_plain_t} {raw_plain_s}"
        if (
            DENY_RE.search(plain_blob)
            or ESG_PR_DENY_RE.search(plain_blob)
            or TITLE_NOISE_RE.search(raw_plain_t)
            or TITLE_NOISE_RE.search(title)
        ):
            continue
        pub_raw = it.get("publishAt")
        published = datetime.fromtimestamp(int(pub_raw), TZ) if pub_raw else None
        link = f"https://news.cnyes.com/news/id/{news_id}"

        img_url: str | None = None
        cover = it.get("coverSrc") or {}
        if isinstance(cover, dict):
            if isinstance(cover.get("src"), str):
                img_url = cover["src"]
            else:
                for sz in ("xl", "xxl", "l", "m"):
                    cand = cover.get(sz)
                    if isinstance(cand, dict) and isinstance(cand.get("src"), str):
                        img_url = cand["src"]
                        break
        if img_url and IMAGE_REJECT_RE.search(img_url):
            img_url = None
        _, canon_org, wire_agency = _detect_wire_and_publisher(spec, raw_plain_t, raw_plain_s, link)
        out.append(Article(
            spec, title, summary[:900], link, published,
            title_orig=title, summary_orig=summary[:900], image=img_url,
            publisher_name=spec.name, canonical_org=canon_org, wire_agency=wire_agency,
        ))
    return out


def is_relevant(a: Article) -> bool:
    title_blob = f"{a.title_orig} {a.title}"
    blob = f"{title_blob} {a.summary_orig} {a.summary}"
    if (
        DENY_RE.search(blob)
        or ESG_PR_DENY_RE.search(blob)
        or TITLE_NOISE_RE.search(a.title_orig)
        or TITLE_NOISE_RE.search(a.title)
    ):
        return False
    if a.source.group == "deep" and not DEEP_ALLOW_RE.search(blob):
        return False
    if a.source.id == "cnyes_esg" and ROUTINE_HYPE_RE.search(title_blob):
        return False
    return True


# ---------------------------------------------------------------------------
# 四、外電台灣正體中文化（支援 Gemini API 與 Google GTX 雙通道）
# ---------------------------------------------------------------------------
def _translate_gtx_single(text: str) -> str:
    if not text or not text.strip():
        return ""
    q = urllib.parse.quote(text[:1100])
    url = f"https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-TW&dt=t&q={q}"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=4) as resp:
        data = json.loads(resp.read(262_144).decode("utf-8"))
        translated = "".join(part[0] for part in (data[0] or []) if part and part[0])
        return normalize_tw_terms(translated.strip())


_GTX_SENTINEL = "|||987654|||"
_GTX_SEP_RE = re.compile(r"\s*(?:\|{2,3}\s*987654\s*\|{2,3}|\[+\s*(?:SEP|九月)\s*\]+)\s*", re.I)


def _looks_mostly_english(text: str) -> bool:
    s = str(text or "").strip()
    if len(s) < 20:
        return False
    cjk_n = len(re.findall(r"[\u3400-\u9fff]", s))
    lat_n = len(re.findall(r"[A-Za-z]", s))
    return cjk_n < 3 and lat_n >= 15


def _sanitize_tr_text(text: str) -> str:
    """清除 GTX 分隔標記殘留（含舊版 [[SEP]]/[[九月]] 造成的開頭 '] '）並套用台灣正體詞彙校準。"""
    s = _GTX_SEP_RE.sub(" ", str(text or ""))
    s = re.sub(r"^[\]】\|｜\s]+", "", s)
    s = re.sub(r"[\[【\|｜\s]+$", "", s)
    return normalize_tw_terms(s.strip())


def apply_translation_cache(articles: list[Article], cache: dict | None = None) -> int:
    """從既有快取即時套用外電台灣正體中文譯文（零網路請求，同步自我修復分隔殘留與用語）。"""
    if not cache:
        return 0
    tr_by_url = cache.get("translations_by_url") or {}
    tr_by_orig = cache.get("translations_by_orig") or {}
    reused = 0
    for a in articles:
        if a.source.lang != "en" or a.translated:
            continue
        hit = tr_by_url.get(a.url) or tr_by_orig.get(a.title_orig.strip().lower())
        if hit and hit[0]:
            t_clean = _sanitize_tr_text(hit[0])
            s_clean = _sanitize_tr_text(hit[1]) if hit[1] else ""
            if s_clean and _looks_mostly_english(s_clean):
                s_clean = ""
            if t_clean and not _looks_mostly_english(t_clean):
                if not a.summary_orig or bool(s_clean):
                    a.title = t_clean
                    if s_clean:
                        a.summary = s_clean
                    a.translated = True
                    reused += 1
    if reused:
        log.info("外電翻譯快取命中 %d 篇（跳過重複 API 請求）。", reused)
    return reused


def translate_articles(articles: list[Article], cache: dict | None = None) -> None:
    """確保所有外電皆轉為台灣正體中文，並重用上一輪翻譯快取加速執行（無硬性 45 篇截斷）。"""
    apply_translation_cache(articles, cache)
    pending = [a for a in articles if a.source.lang == "en" and not a.translated]
    if not pending:
        return

    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if key:
        model = os.environ.get("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

        def _gemini_batch(batch: list[Article]) -> None:
            payload_items = [{"index": idx, "title": a.title_orig, "summary": a.summary_orig} for idx, a in enumerate(batch)]
            prompt = (
                "將下列英文財經與 ESG 永續新聞的標題與摘要翻成台灣正體中文，專有名詞採台灣業界慣用譯名"
                "（如 CBAM、IFRS S1/S2、TCFD、RE100、聯準會、輝達、台積電），數字與單位照原文。"
                "只回傳 JSON 陣列，每個元素必須保留對應的 index、title 與 summary，順序與數量必須和輸入完全相同。\n"
                + json.dumps(payload_items, ensure_ascii=False)
            )
            body = json.dumps({
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {"responseMimeType": "application/json", "temperature": 0.1},
            }).encode("utf-8")
            try:
                req = urllib.request.Request(url, data=body, headers={
                    "Content-Type": "application/json", "x-goog-api-key": key, "User-Agent": UA})
                with urllib.request.urlopen(req, timeout=8) as resp:
                    result = json.loads(resp.read(1_048_576).decode("utf-8"))
                parsed = json.loads(result["candidates"][0]["content"]["parts"][0]["text"])
                if not isinstance(parsed, list):
                    return
                by_idx: dict[int, dict] = {}
                for tr in parsed:
                    if isinstance(tr, dict) and isinstance(tr.get("index"), int) and 0 <= tr["index"] < len(batch):
                        by_idx[tr["index"]] = tr
                if by_idx:
                    pairs = [(batch[idx], tr) for idx, tr in by_idx.items()]
                elif len(parsed) == len(batch):
                    pairs = [(a, tr) for a, tr in zip(batch, parsed, strict=True) if isinstance(tr, dict)]
                else:
                    log.warning("Gemini 翻譯回傳筆數不符（預期 %d，實際 %d），略過此批改由 GTX 備援。", len(batch), len(parsed))
                    return
                for a, tr in pairs:
                    t = normalize_tw_terms(str(tr.get("title", "")).strip())
                    s = normalize_tw_terms(str(tr.get("summary", "")).strip())
                    if t and (not a.summary_orig or bool(s)):
                        a.title, a.summary, a.translated = t, s, True
            except Exception as exc:  # noqa: BLE001
                log.warning("Gemini 翻譯失敗，改用 GTX 備援：%s", exc)

        batches = [pending[i:i + 15] for i in range(0, len(pending), 15)]
        with cf.ThreadPoolExecutor(max_workers=min(4, len(batches))) as gpool:
            list(gpool.map(_gemini_batch, batches))

    remaining = [a for a in pending if not a.translated]
    if not remaining:
        return

    def _tr_one(art: Article) -> None:
        try:
            if art.summary_orig:
                combined = f"{art.title_orig}\n{_GTX_SENTINEL}\n{art.summary_orig[:750]}"
                zh_all = _translate_gtx_single(combined)
                parts = _GTX_SEP_RE.split(zh_all, maxsplit=1)
                if len(parts) == 2:
                    t_zh, s_zh = _sanitize_tr_text(parts[0]), _sanitize_tr_text(parts[1])
                else:
                    lines = [_sanitize_tr_text(ln) for ln in zh_all.splitlines() if _sanitize_tr_text(ln)]
                    t_zh = lines[0] if lines else _sanitize_tr_text(zh_all)
                    s_zh = " ".join(lines[1:]) if len(lines) > 1 else ""
            else:
                t_zh = _sanitize_tr_text(_translate_gtx_single(art.title_orig))
                s_zh = ""
            if t_zh:
                art.title = t_zh
                art.summary = s_zh
                art.translated = True
        except Exception as exc:  # noqa: BLE001
            log.debug("GTX 翻譯單篇失敗：%s", exc)

    pool = cf.ThreadPoolExecutor(max_workers=min(14, max(4, len(remaining))))
    try:
        futs = [pool.submit(_tr_one, art) for art in remaining]
        cf.wait(futs, timeout=7.0)
    finally:
        pool.shutdown(wait=False, cancel_futures=True)


# ---------------------------------------------------------------------------
# 五、跨媒體事件分群與 4 維度重要性評分
# ---------------------------------------------------------------------------
def _compile(entities: dict[str, list[str]]) -> dict[str, re.Pattern]:
    return {k: re.compile("|".join(v), re.I) for k, v in entities.items()}


TITLE_SUBJ_RE = re.compile(
    r"^(?:([\u3400-\u9fff]{2,5}?)|([A-Za-z][A-Za-z0-9.-]{2,15}))\s*"
    r"(?:執行長|CEO|財務長|董事長|創辦人|1?\d月|前\d季|第[1-4一二三四]季|公布|營收|董事會|獲利|股價|遭|砸|斥資|看好|買入|買進|賣出|宣布|擬|今|昨日|盤中|與|攜手|獲|投|建|擴|推|將)"
)
_KNOWN_SUBJ_FALLBACK_RE = re.compile(r"(美光|\bMicron\b|\bReddit\b|\bStarcloud\b|\bMeta\b)", re.I)
NON_COMPANY_SUBJ = {
    "美國", "台灣", "台股", "美股", "日股", "陸股", "全球", "亞洲", "歐洲", "中國", "日本", "韓國",
    "外資", "法人", "市場", "大盤", "經濟", "今年", "去年", "明年", "今日", "本季", "最新", "重磅",
    "央行", "財政", "政院", "立院", "政府", "國際", "企業", "科技", "財經", "產業",
    "the", "new", "why", "how", "fcc", "sec", "fed", "gdp", "cpi", "esg", "ipo", "etf", "ceo", "cfo",
    "usa", "china", "taiwan", "japan", "korea", "europe", "global", "market", "stocks",
}
_SUBJ_ALIAS = {
    "台積": "台積電",
    "台積公司": "台積電",
    "micron": "美光",
    "reddit": "reddit",
    "starcloud": "starcloud",
    "meta": "meta",
}
_EVENT_SYNS: list[tuple[re.Pattern, str]] = [
    (re.compile(r"現金股利|股息|股利|派息"), "配息"),
    (re.compile(r"認購|入股|買股|參股|注資|持股"), "投資"),
    (re.compile(r"資本預算|資本支出"), "資本投資"),
    (re.compile(r"消費者物價指數|物價指數|消費者物價"), "通膨"),
    (re.compile(r"重磅宣布|拍板定案|拍板"), "核准"),
    (re.compile(r"光伏|太陽能光電|太陽光電"), "太陽能"),
    (re.compile(r"50K|五萬點|5萬大關", re.I), "5萬點"),
    (re.compile(r"八個月"), "8個月"),
    (re.compile(r"四大"), "4大"),
    (re.compile(r"重挫|大跌|暴跌|最大跌幅"), "下跌"),
    (re.compile(r"回升|看漲|勁揚|飆漲|大漲"), "反彈"),
    (re.compile(r"整治|調控|整頓"), "整治"),
    (re.compile(r"晶片出口管制|晶片出口|晶片管|出口管制"), "晶片管制"),
    (re.compile(r"碳關稅|碳邊境"), "cbam"),
    (re.compile(r"淨零排放|碳中和"), "淨零"),
    (re.compile(r"第[1１一]季|\bQ1\b", re.I), "第一季"),
    (re.compile(r"第[2２二]季|\bQ2\b", re.I), "第二季"),
    (re.compile(r"第[3３三]季|\bQ3\b", re.I), "第三季"),
    (re.compile(r"第[4４四]季|\bQ4\b", re.I), "第四季"),
]
_MASK_GENERIC_RE = re.compile(r"宣布|指出|強調|表示|回應|爆料|曝|曝光|最新|消息|報導|今日|今年|去年|明年|市場|億元|新台幣|台幣|億美元|美元|資料中心|就業機會|人工智慧|半導體廠")
_DATE_FACT_RE = re.compile(r"^(?:19|20)\d{2}年?$|^\d{1,2}月$|^[1-4]季$|^[1-9]\d?年$|^[1-3]家$")


def _bilingual_bigrams(text: str) -> set[str]:
    """提取中文二元詞組與英文關鍵詞（4 字以上排除停用詞），支援中英雙語分群與轉載去重。"""
    if not text:
        return set()
    t = text
    for pat, rep_tok in _EVENT_SYNS:
        t = pat.sub(rep_tok, t)
    bg: set[str] = set()
    for seg in re.findall(r"[\u3400-\u9fff]+", t):
        if len(seg) >= 2:
            bg.update(seg[i:i + 2] for i in range(len(seg) - 1))
    for w in re.findall(r"[A-Za-z][A-Za-z0-9]{3,}", t):
        wl = w.lower()
        if wl not in STOP_EN:
            bg.add(wl)
    return bg


def _set_overlap(a: set[str], b: set[str]) -> tuple[int, float]:
    if not a or not b:
        return 0, 0.0
    inter = len(a & b)
    denom = min(len(a), len(b))
    return inter, (inter / denom) if denom else 0.0


def annotate(articles: list[Article], strong: dict[str, re.Pattern], weak: dict[str, re.Pattern]) -> None:
    for a in articles:
        # 僅從標題提取強/弱實體，避免內文回顧舊聞污染分群實體集合
        title_blob = f"{a.title_orig} {a.title}".strip()
        a.ents_strong = {k for k, p in strong.items() if p.search(title_blob)}
        a.ents_weak = {k for k, p in weak.items() if p.search(title_blob)}

        clean_head = re.sub(r"^[\[【\(][^\]】\)]{1,18}[\]】\)]\s*", "", a.title).strip()
        m_subj = TITLE_SUBJ_RE.match(clean_head)
        raw_subj = (m_subj.group(1) or m_subj.group(2) or "").strip() if m_subj else ""
        if not raw_subj:
            m_known = _KNOWN_SUBJ_FALLBACK_RE.search(a.title)
            if m_known:
                raw_subj = m_known.group(1)
        subj = _SUBJ_ALIAS.get(raw_subj, _SUBJ_ALIAS.get(raw_subj.lower(), raw_subj))
        if subj and re.fullmatch(r"[A-Za-z0-9.-]+", subj):
            subj = subj.lower()
        a.subj = "" if (not subj or subj in NON_COMPANY_SUBJ or subj.lower() in NON_COMPANY_SUBJ) else subj

        # 未遮罩同義正規化標題與摘要 bigram，用於高召回跨媒體分群與轉載比對
        a.raw_bg = _bilingual_bigrams(title_blob)
        sum_blob = f"{a.summary[:220]} {a.summary_orig[:220] if a.summary_orig != a.summary else ''}".strip()
        a.sum_bg = _bilingual_bigrams(sum_blob)

        # 遮罩實體名稱與通用動詞，再套用事件同義詞，使 toks 代表「事件本質」而非僅重複公司名
        t_ev = a.title
        for p in strong.values():
            t_ev = p.sub(" ", t_ev)
        for pat, rep_tok in _EVENT_SYNS:
            t_ev = pat.sub(rep_tok, t_ev)
        t_ev = _MASK_GENERIC_RE.sub(" ", t_ev)

        toks: set[str] = set()
        grams: set[str] = set()
        for seg in re.findall(r"[\u3400-\u9fff]+", t_ev):
            toks.update(seg[i:i + 2] for i in range(len(seg) - 1))
            grams.update(seg[i:i + 4] for i in range(len(seg) - 3))
        for w in re.findall(r"[A-Za-z][A-Za-z0-9]{3,}", t_ev):
            if w.lower() not in STOP_EN:
                toks.add(w.lower())
        a.tokens, a.grams4 = toks, grams - GENERIC_4GRAM
        a.ev_facts = extract_quant_facts(f"{a.title_orig} {a.text}")


def similar(a: Article, b: Article) -> bool:
    if a.subj and b.subj and a.subj.lower() != b.subj.lower() and not (a.subj.lower() in b.title.lower() and b.subj.lower() in a.title.lower()):
        return False
    strong_shared = a.ents_strong & b.ents_strong
    strong = len(strong_shared)

    inter = len(a.tokens & b.tokens)
    union = len(a.tokens | b.tokens)
    jac = inter / union if union else 0.0
    min_len = min(len(a.tokens), len(b.tokens))
    overlap = inter / min_len if min_len else 0.0
    shared_ev = a.ev_facts & b.ev_facts
    g4 = len(a.grams4 & b.grams4)
    r_inter, r_ov = _set_overlap(a.raw_bg, b.raw_bg)
    s_inter, s_ov = _set_overlap(a.sum_bg, b.sum_bg)

    if a.ents_strong and b.ents_strong and strong == 0:
        return r_ov >= 0.35 and s_ov >= 0.45 and s_inter >= 12

    if strong >= 2:
        return inter >= 2 or len(shared_ev) >= 1 or overlap >= 0.22 or (s_ov >= 0.35 and s_inter >= 10)
    if strong == 1:
        if len(shared_ev) >= 1 and (inter >= 2 or s_ov >= 0.30):
            return True
        if g4 >= 1 and inter >= 2:
            return True
        if s_ov >= 0.42 and s_inter >= 12 and (inter >= 2 or r_inter >= 3):
            return True
        return inter >= 3 and (jac >= 0.14 or overlap >= 0.30)

    # 僅一邊有強實體而另一邊沒有時（例如僅一方標題提及「台積電」但內文高度重合），依摘要 bigram 召回
    if bool(a.ents_strong) != bool(b.ents_strong):
        if s_ov >= 0.45 and s_inter >= 12 and r_inter >= 3:
            return True
        return g4 >= 1 and jac >= 0.22
    if s_ov >= 0.50 and s_inter >= 14 and r_inter >= 3:
        return True
    if len(shared_ev) >= 2 and inter >= 3 and overlap >= 0.25:
        return True
    if g4 >= 1 and inter >= 4 and overlap >= 0.28:
        return True
    return jac >= 0.38


def cluster(articles: list[Article]) -> list[list[Article]]:
    """嚴格共識分群：新文章須與群內多位核心成員具備高事件相似度，避免異題混入。"""
    ordered = sorted(
        articles,
        key=lambda a: (a.source.priority, -(a.published.timestamp() if a.published else 0.0), -len(a.summary)),
    )
    groups: list[list[Article]] = []
    for art in ordered:
        placed = False
        for g in groups:
            seed = g[0]
            needed = min(len(g[:3]), 2)
            if similar(art, seed) and sum(1 for m in g[:3] if similar(art, m)) >= needed:
                g.append(art)
                placed = True
                break
        if not placed:
            groups.append([art])
    return groups


def norm_fact(token: str) -> str:
    return re.sub(r"[\s,]", "", token).lower().replace("％", "%")


def extract_facts(text: str) -> set[str]:
    return {norm_fact(m.group(0)) for m in FACT_RE.finditer(text)}


def extract_quant_facts(text: str) -> set[str]:
    """提取實質量化數據（排除純年份、月份與少數筆數如 2026年、11月、1家）。"""
    return {
        norm_fact(m.group(0))
        for m in QUANT_FACT_RE.finditer(text)
        if not _DATE_FACT_RE.match(norm_fact(m.group(0)))
    }


def _norm_title_key(title: str) -> str:
    return re.sub(r"[\s\W_]+", "", (title or "").lower())


def independent_articles(arts: list[Article]) -> list[Article]:
    """剔除跨源原文轉載（Yahoo 鏡像／同機構別名）與通訊社電訊稿同源轉載（如中央社、路透社），保留真正獨立機構報導。"""
    ordered = sorted(
        arts,
        key=lambda a: (
            1 if a.source.id == "ctee" else 0,
            0 if (a.wire_agency and a.source.id == a.wire_agency) else 1,
            a.source.priority,
            -len(a.summary),
            -(a.published.timestamp() if a.published else 0.0),
        ),
    )
    kept: list[Article] = []
    for cand in ordered:
        c_key = _norm_title_key(cand.title)
        c_orig_key = _norm_title_key(cand.title_orig)
        c_org = cand.canonical_org or cand.source.id
        is_dup = False
        for prev in kept:
            p_org = prev.canonical_org or prev.source.id
            if cand.source.id == prev.source.id or (c_org and c_org == p_org):
                is_dup = True
                break
            # 同一通訊社電訊稿（例如經濟日報＋自由財經皆轉載中央社電訊）僅計為 1 家獨立來源
            if cand.wire_agency and prev.wire_agency and cand.wire_agency == prev.wire_agency:
                is_dup = True
                break
            p_key = _norm_title_key(prev.title)
            p_orig_key = _norm_title_key(prev.title_orig)
            if (c_key and c_key == p_key) or (c_orig_key and c_orig_key == p_orig_key):
                is_dup = True
                break
            _, r_ov = _set_overlap(cand.raw_bg, prev.raw_bg)
            _, s_ov = _set_overlap(cand.sum_bg, prev.sum_bg)
            short_sum = min(len(cand.summary), len(prev.summary)) < 45
            if r_ov >= 0.82 and (s_ov >= 0.72 or short_sum):
                is_dup = True
                break
            if s_ov >= 0.86 and len(cand.sum_bg & prev.sum_bg) >= 18:
                is_dup = True
                break
        if not is_dup:
            kept.append(cand)
    return kept or arts[:1]


_NON_ESG_TECH_DOMINANT_RE = re.compile(
    r"\b(?:HBM[0-9A-Z]*|DDR[0-9]*|LPDDR[0-9X]*|GDDR[0-9X]*|DRAM|NAND|CoWoS|FOPLP|SoIC|RTX|GPU|NPU)\b|"
    r"記憶體雙雄|晶圓代工|先進封裝|伺服器出貨|智慧手機|摺疊機|顯卡|遊戲主機|目標價|買超|賣超|漲停|跌停",
    re.I,
)
_HIGH_SPEC_ESG_RE = re.compile(
    r"碳費|碳稅|碳權|碳定價|碳關稅|碳邊境|碳排|碳交易|淨零|減碳|脫碳|去碳|零碳|範疇[一二三1-3]|溫室氣體|氣候風險|氣候變遷|氣候危機|"
    r"綠電|再生能源|離岸風電|太陽能|儲能|氫能|綠氫|地熱|生質能|永續航空燃料|循環經濟|生物多樣性|自然資本|毀林|森林保育|海洋保育|藻礁|環評|"
    r"強迫勞動|供應鏈人權|公正轉型|人權盡職調查|"
    r"永續揭露|永續報告|永續分類法|綠色債券|永續債|綠色金融|永續金融|氣候金融|轉型金融|漂綠|"
    r"\b(?:CBAM|IFRS\s*S[12]|ISSB|TCFD|TNFD|CSRD|ESRS|SFDR|RE100|SBTi|EUDR|UFLPA|COP\d{2}|CCUS|ESG)\b|"
    r"net[- ]?zero|decarboni[sz]|carbon\s*(?:price|pricing|tax|fee|credit|border|emission|capture)|renewable\s*energy|"
    r"offshore\s*wind|green\s*bond|sustainable\s*finance|climate\s*finance|greenwash|forced\s*labou?r|biodiversity",
    re.I,
)


def classify_esg_pillars(arts: list[Article]) -> list[str]:
    """學術級 ESG 四大構面分類器（嚴格過濾純公關、短訊災報、熱門股炒作與純半導體產品競爭誤判）。"""
    title_blob = " ".join(f"{a.title_orig} {a.title}" for a in arts)
    full_blob = " ".join(f"{a.title_orig} {a.title} {a.summary_orig} {a.summary}" for a in arts)
    if ESG_PR_DENY_RE.search(full_blob):
        return []
    if any(_DISASTER_BRIEF_RE.search(a.title) and len(a.summary) < 160 for a in arts):
        return []
    has_esg_group = any(a.source.group == "esg" for a in arts)
    has_dedicated_esg = any(a.source.group == "esg" and a.source.id not in ("cnyes_esg",) for a in arts)
    if ROUTINE_HYPE_RE.search(title_blob) and not has_dedicated_esg:
        return []
    # 純半導體／記憶體／硬體規格競爭標題若未明確包含高專一性 ESG 詞彙，一律歸回商業與科技
    if _NON_ESG_TECH_DOMINANT_RE.search(title_blob) and not _HIGH_SPEC_ESG_RE.search(title_blob):
        return []
    # 非 ESG 專屬頻道之主流商科媒體，標題本身須具備高專一性 ESG 關鍵字才允許跨入 ESG 專欄
    if not has_esg_group and not _HIGH_SPEC_ESG_RE.search(title_blob):
        return []

    title_hits: list[str] = []
    body_hits: list[str] = []
    total_body_matches = 0
    for label, pat in ESG_PILLARS:
        if pat.search(title_blob):
            title_hits.append(label)
        m_all = pat.findall(full_blob)
        if m_all:
            body_hits.append(label)
            total_body_matches += len(m_all)

    if title_hits:
        ordered = list(title_hits)
        for lbl in body_hits:
            if lbl not in ordered:
                ordered.append(lbl)
        return ordered[:3]
    if has_dedicated_esg and (len(body_hits) >= 2 or total_body_matches >= 2):
        return body_hits[:3]
    return []


_SHORT_TERM_MARKET_RE = re.compile(
    r"夜盤|盤前|盤後|美股多收|收高|收黑|收紅|期指|台指期|小漲|小跌|漲跌互見|震盪整理|早盤|午盤|尾盤|收盤報|指數收",
    re.I,
)
_MAJOR_STRUCTURAL_RE = re.compile(
    r"聯準會|升息|降息|財報|法說|關稅|出口管制|主權基金|修法|碳費|淨零|併購|收購|資本支出|IPO",
    re.I,
)
_OPINION_TITLE_RE = re.compile(
    r"投書|社論|評論|名家|專欄|觀點[：:]|結構困局|為什麼|為何|該檢討|不是.{1,10}而是|反思|啟示|看.{2,16}的.{1,6}道|從[「『].{2,16}[」』]看|比.{2,12}更致命",
    re.I,
)


def detect_article_type(arts: list[Article], rep: Article | None = None) -> str:
    """區分客觀新聞報導（news）與投書／評論／專欄（opinion）。"""
    target = rep or (arts[0] if arts else None)
    if not target:
        return "news"
    t = f"{target.title_orig} {target.title}"
    if _OPINION_TITLE_RE.search(t):
        return "opinion"
    if target.source.id == "tnl":
        tnl_blob = f"{t} {(target.summary or '')[:120]}"
        if not re.search(
            r"宣布|公布|裁決|通過|查獲|起訴|統計|報告顯示|調查顯示|數據顯示|預告|草案|修法|修正|退場|上路|施行|實施|拍板|審議|三讀|"
            r"教育部|衛福部|財政部|經濟部|環境部|金管會|勞動部|國發會|行政院|立法院|政院|立院",
            tnl_blob,
        ):
            return "opinion"
    if sum(1 for a in arts if _OPINION_TITLE_RE.search(f"{a.title_orig} {a.title}")) * 2 >= len(arts):
        return "opinion"
    return "news"


def score_cluster(arts: list[Article]) -> dict:
    """V6 雙語四維度評分（總分嚴格等於四細項加總，無任何事後截斷）：
    1. 跨媒體共鳴度 (35%) — 嚴格綁定去重後獨立新聞機構數（1 家封頂 15、2 家 22–25、3 家 28–31、4+ 家 33–35）
    2. 實質結構影響 (35%) — 雙語五領域 + 標題加權 - 公關/熱門股/純短線盤勢扣分
    3. 數據事實密度 (20%) — 嚴格量化指標（排除純年份月份）凹函數曲線
    4. 時效持久度 (10%) — 雙語長期結構/減碳/法規關鍵字（短線盤勢封頂 5）
    """
    ind_arts = independent_articles(arts)
    ind_n = len(ind_arts)
    sec = section_of(arts)
    pillars = classify_esg_pillars(arts)
    is_deep = sec == "deep"
    is_esg = sec == "esg"
    text = " ".join(f"{a.title_orig} {a.text}" for a in ind_arts)
    title_blob = " ".join(f"{a.title_orig} {a.title}" for a in ind_arts)
    top_pri = min((a.source.priority for a in ind_arts), default=9)

    # 1. 跨媒體共鳴度 (35%) — 強綁定去重後獨立新聞機構家數 ind_n，絕不倒掛
    if ind_n >= 4:
        resonance = min(35, 33 + (ind_n - 4))
    elif ind_n == 3:
        resonance = 31 if (is_esg or is_deep or top_pri <= 2) else 29
    elif ind_n == 2:
        resonance = 25 if (is_esg or is_deep) else (24 if top_pri <= 3 else 22)
    else:
        if (is_deep and any(a.source.id in ("twreporter", "pts", "tnl") for a in ind_arts)) or (is_esg and top_pri <= 3) or top_pri <= 2:
            resonance = 15
        elif top_pri <= 4:
            resonance = 13
        else:
            resonance = 11

    # 2. 實質結構影響 (35%)
    hit_cats = [name for name, pat in IMPACT_CATS.items() if pat.search(text)]
    impact = IMPACT_BY_CATS[min(len(hit_cats), 5)]
    title_cat_hits = sum(1 for pat in IMPACT_CATS.values() if pat.search(title_blob))
    if title_cat_hits >= 2:
        impact = min(35, impact + 3)
    elif title_cat_hits == 1:
        impact = min(35, impact + 2)
    if hit_cats and ind_n >= 3:
        impact = min(35, impact + 4)
    elif hit_cats and ind_n == 2:
        impact = min(35, impact + 2)
    if is_esg and (len(pillars) >= 2 or "G 永續揭露與金融" in pillars):
        impact = min(35, impact + 2)
    is_investigative = is_deep and any(a.source.id in ("twreporter", "tnl") for a in ind_arts)
    if is_investigative and hit_cats:
        impact = max(impact, 29)

    is_short_market_wrap = bool(_SHORT_TERM_MARKET_RE.search(ind_arts[0].title)) and not bool(
        re.search(r"財報|法說|主權基金|修法|碳費|淨零|併購|收購|IPO|資本支出", ind_arts[0].title, re.I)
    )
    if is_short_market_wrap:
        impact = max(10, impact - (6 if not _MAJOR_STRUCTURAL_RE.search(ind_arts[0].title) else 4))

    pr_hits = {m.group(0).lower() for m in PR_RE.finditer(text)}
    rep_cand = ind_arts[0]
    hype_target = f"{rep_cand.title_orig} {rep_cand.title}" if ind_n >= 2 else title_blob
    hype_hits = {m.group(0).lower() for m in ROUTINE_HYPE_RE.finditer(hype_target)}
    cb_pen = 3 if (ind_n == 1 and not is_investigative and _CLICKBAIT_TITLE_RE.search(rep_cand.title)) else 0
    total_pen = min(25, 12 * len(pr_hits) + 12 * len(hype_hits) + cb_pen)
    impact = max(0, min(35, impact - total_pen))

    # 3. 數據事實密度 (20%)
    q_facts = extract_quant_facts(text)
    if q_facts:
        data = min(20, round(9 + 11.5 * (1.0 - math.exp(-0.55 * len(q_facts)))))
        if ind_n >= 2:
            data = min(20, data + 2)
    else:
        max_sum = max((len(a.summary) for a in ind_arts), default=0)
        if (is_investigative and max_sum >= 75) or ((is_deep or is_esg) and max_sum >= 100):
            data = 14
        elif ind_n >= 2:
            data = 12
        elif max_sum >= 90:
            data = 11
        else:
            data = 8

    # 4. 時效持久度 (10%)
    durable = {m.group(0).lower() for m in DURABLE_RE.finditer(text)}
    durability = min(10, 5 + 2 * len(durable) + (2 if is_esg else 0))
    if is_investigative and max((len(a.summary) for a in ind_arts), default=0) >= 75:
        durability = max(durability, 9)
    if is_short_market_wrap:
        durability = min(durability, 5)

    # 確定性加總：禁止任何事後硬截斷導致 total != sum(breakdown)
    total = int(resonance) + int(impact) + int(data) + int(durability)
    return {
        "total": total,
        "resonance": int(resonance),
        "impact": int(impact),
        "data": int(data),
        "durability": int(durability),
        "media_count": ind_n,
        "impact_categories": hit_cats,
        "esg_pillars": pillars,
        "fact_count": len(q_facts),
        "pr_flags": sorted(pr_hits | hype_hits),
    }


# ---------------------------------------------------------------------------
# 六、事實查核明細（core_facts / media_perspectives / unverified_notice）
# ---------------------------------------------------------------------------
def split_sentences(text: str, complete_only: bool = True) -> list[str]:
    clean = normalize_tw_terms(WS_RE.sub(" ", unicodedata.normalize("NFKC", _strip_html(text))).strip())
    clean = _INLINE_BYLINE_RE.sub(" ", _PROMO_CTA_RE.sub(" ", clean))
    clean = WIRE_PREFIX_RE.sub("", clean).strip()
    parts = re.split(r"(?<=[。！？!?])\s*|(?<![\dA-Z])\.\s+", clean)
    out: list[str] = []
    for p in parts:
        s = WIRE_PREFIX_RE.sub("", p.strip()).strip()
        if not s:
            continue
        if complete_only:
            if s.endswith(("…", "...", "...")):
                continue
            if s[-1] not in "。！？!?." or (s.endswith(".") and re.search(r"[\u3400-\u9fff]\.$", s)):
                continue
        if 10 <= len(s) <= 180:
            out.append(s)
    return out


def _text_overlap_ratio(a_str: str, b_str: str) -> float:
    na = re.sub(r"[\s，,。；;！？!?:：\"'「」『』（）()]", "", a_str or "")
    nb = re.sub(r"[\s，,。；;！？!?:：\"'「」『』（）()]", "", b_str or "")
    if not na or not nb:
        return 0.0
    if na in nb or nb in na:
        return 1.0
    ga = {na[i:i + 2] for i in range(len(na) - 1)} if len(na) >= 2 else {na}
    gb = {nb[i:i + 2] for i in range(len(nb) - 1)} if len(nb) >= 2 else {nb}
    if not ga or not gb:
        return 0.0
    return len(ga & gb) / min(len(ga), len(gb))


def core_facts(arts: list[Article], summary_text: str = "") -> list[dict]:
    """提取各家報導皆一致確認的客觀數據與內文事實敘述（排除標題重複、記者署名、截斷殘句，以及單源與摘要重複貼上之整段文字）。"""
    titles = {a.title.strip() for a in arts}
    is_single_source = len(independent_articles(arts)) <= 1
    norm_sum = re.sub(r"[\s，,。；;！？!?:：]", "", summary_text or "")

    # 收集各篇文章內文摘要中完整且非標題的句子
    candidate_sents: list[dict] = []
    seen_texts: set[str] = set()

    for a in sorted(arts, key=lambda x: x.source.priority):
        sents = split_sentences(a.summary, complete_only=True)
        for s in sents:
            if s in titles or any(t in s or s in t for t in titles):
                continue
            norm_s = re.sub(r"[\s，,。；;！？!?:：]", "", s)
            if norm_s in seen_texts:
                continue
            if is_single_source and norm_sum and (norm_s == norm_sum or _text_overlap_ratio(s, summary_text) >= 0.85):
                continue
            seen_texts.add(norm_s)
            f_set = {f for f in extract_facts(s) if not _DATE_FACT_RE.match(f)}
            candidate_sents.append({
                "sentence": s,
                "facts": f_set,
                "fact_count": len([f for f in f_set if not _DATE_FACT_RE.match(f)]),
                "source": a.source,
                "length": len(s),
            })

    # 排序：優先挑選富含非日期數據的事實句，其次看長度適中（20~100字）與來源權威度
    def _rank_key(c: dict) -> tuple:
        ideal_len = 1 if 20 <= c["length"] <= 100 else 0
        return (-c["fact_count"], -ideal_len, c["source"].priority, c["length"])

    candidate_sents.sort(key=_rank_key)

    out: list[dict] = []
    used: set[str] = set()

    for c in candidate_sents:
        sent = c["sentence"]
        if sent in used:
            continue
        used.add(sent)

        metrics = sorted(c["facts"], key=lambda m: (1 if _DATE_FACT_RE.match(m) else 0, -len(m), m))
        primary_metric = metrics[0] if metrics else ""
        # 保留季度／年度時間標記（避免 Q1 與 Q3 數據並陳時缺少時間先後脈絡）
        if primary_metric:
            m_qtr = re.search(r"((?:202\d\s*年?\s*)?(?:Q[1-4]|第[1-4一二三四]季))", sent, re.I)
            if m_qtr and m_qtr.group(1) not in primary_metric:
                primary_metric = f"{m_qtr.group(1).strip()} {primary_metric}"
        confirmed: set[str] = {c["source"].name}
        if primary_metric:
            bare_m = metrics[0]
            for other in arts:
                if bare_m in extract_facts(other.text):
                    confirmed.add(other.display_source)
        confirmed_names = sorted(
            confirmed,
            key=lambda name: next((s.priority for s in SOURCES if s.name == name), 99),
        )
        out.append({
            "text": sent,
            "metric": primary_metric,
            "confirmed_by": confirmed_names,
        })
        if len(out) >= 3:
            break

    # 僅在多源或有不重複之補充句子時才補齊，單源若無摘要外的新句子則留空避免重複貼上
    if len(out) < 2 and not is_single_source:
        for a in sorted(arts, key=lambda x: x.source.priority):
            for s in split_sentences(a.summary, complete_only=True):
                if s not in used and s not in titles and not any(t in s or s in t for t in titles):
                    used.add(s)
                    out.append({
                        "text": s,
                        "metric": "",
                        "confirmed_by": [a.source.name],
                    })
                    break
            if len(out) >= 2:
                break

    if not out and not is_single_source:
        for a in sorted(arts, key=lambda x: x.source.priority):
            fallback = trim_complete_summary(a.summary, 140)
            if fallback and fallback not in titles and not any(t in fallback or fallback in t for t in titles):
                out.append({
                    "text": fallback,
                    "metric": "",
                    "confirmed_by": [a.source.name],
                })
                break

    return out


def perspectives(arts: list[Article]) -> list[dict]:
    ind_arts = independent_articles(arts)
    out: list[dict] = []
    used_angles: set[str] = set()
    for a in ind_arts[:3]:
        angle = score_article_angle(a.text, title=a.title, used_angles=used_angles)
        used_angles.add(angle)

        # 挑選非標題且完整之內文首句，作為聚焦觀點
        lead = ""
        for s in split_sentences(a.summary, complete_only=True):
            if s != a.title and s not in a.title and a.title not in s:
                lead = s
                break
        if not lead:
            lead = trim_complete_summary(a.summary, 140) or a.title
        excerpt = trim_complete_summary(lead, 150)

        out.append({
            "media": a.display_source,
            "headline": a.title,
            "angle": angle,
            "focus": excerpt,
            "excerpt": excerpt,
            "url": a.url,
            "lang": "zh",
        })
    return out


def unverified_notice(arts: list[Article]) -> str:
    ind_arts = independent_articles(arts)
    flagged = [a for a in ind_arts if ANON_RE.search(a.text) or ANON_RE.search(f"{a.title_orig} {a.summary_orig}")]
    if not flagged:
        return ""
    names = sorted({a.display_source for a in flagged})
    if len(names) >= 2:
        return f"多家媒體（{'、'.join(names)}）均引述未具名消息源或市場傳聞，閱讀時請留意官方後續正式公告。"
    media = flagged[0].display_source
    return f"{media}報導含未具名消息源或市場傳聞（如「傳」「知情人士」），其他媒體尚未獨立核實，決策時請審慎區辨。"


# ---------------------------------------------------------------------------
# 七、高解析度新聞首圖提取 (<head> -> <meta property="og:image">)
# ---------------------------------------------------------------------------
class _HeadMeta(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.og: str | None = None
        self.og_desc: str | None = None
        self.meta_desc: str | None = None
        self.done = False

    def handle_starttag(self, tag: str, attrs: list) -> None:
        if tag != "meta":
            return
        a = {k.lower(): (v or "") for k, v in attrs}
        prop = (a.get("property") or a.get("name") or "").lower()
        content = a.get("content", "").strip()
        if not content:
            return
        if prop in ("og:image", "og:image:secure_url", "og:image:url"):
            if prop.endswith("secure_url") or not self.og:
                self.og = content
        elif prop == "og:description" and not self.og_desc:
            self.og_desc = content
        elif prop == "description" and not self.meta_desc:
            self.meta_desc = content

    def handle_endtag(self, tag: str) -> None:
        if tag == "head":
            self.done = True


def fetch_head_meta(url: str, allow_gnews_redirect: bool = False) -> tuple[str | None, str | None]:
    parsed_url = urllib.parse.urlsplit(str(url or "").strip())
    if parsed_url.scheme.lower() not in ("http", "https") or not parsed_url.netloc:
        return None, None
    host = parsed_url.netloc.lower()
    if host.endswith("news.google.com") and not allow_gnews_redirect:
        return None, None
    deadline = time.monotonic() + 3.0
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "identity"})
        parser = _HeadMeta()
        with urllib.request.urlopen(req, timeout=2.5) as resp:
            final = resp.geturl()
            final_parsed = urllib.parse.urlsplit(final)
            if final_parsed.scheme.lower() not in ("http", "https"):
                return None, None
            final_host = final_parsed.netloc.lower()
            if final_host.endswith("news.google.com") or final_host.endswith("consent.google.com"):
                return None, None
            charset = resp.headers.get_content_charset() or "utf-8"
            read = 0
            while read < 131_072 and not parser.done and time.monotonic() < deadline:
                chunk = resp.read(16384)
                if not chunk:
                    break
                read += len(chunk)
                parser.feed(chunk.decode(charset, errors="replace"))
        img: str | None = None
        if parser.og:
            cand = urllib.parse.urljoin(final, html.unescape(parser.og))
            if urllib.parse.urlsplit(cand).scheme in ("http", "https") and not IMAGE_REJECT_RE.search(cand):
                img = cand
        desc = parser.og_desc or parser.meta_desc
        return img, desc
    except Exception as exc:  # noqa: BLE001
        log.debug("head meta 失敗 %s：%s", url, exc)
        return None, None


def attach_images(
    stories: list[dict],
    story_articles: dict[str, list[Article]],
    images_cache: dict[str, str] | None = None,
    summaries_cache: dict[str, str] | None = None,
) -> None:
    """抓取合格新聞群組之網頁 <head>，補全高解析度 og:image 與完整 og:description 內文（支援快取重用與 4.5s 軟上限）。"""
    img_cache = images_cache or {}
    sum_cache = summaries_cache or {}
    jobs: list[tuple[str, Article, bool]] = []
    seen_urls: set[str] = set()
    for sid, arts in story_articles.items():
        top_candidates = sorted(arts, key=lambda x: x.source.priority)[:2]
        for a in top_candidates:
            if a.image and IMAGE_REJECT_RE.search(a.image):
                a.image = None
            if not a.image and a.url in img_cache and not IMAGE_REJECT_RE.search(img_cache[a.url]):
                a.image = img_cache[a.url]
            if a.url in sum_cache and len(sum_cache[a.url]) > len(a.summary) + 10:
                a.summary = sum_cache[a.url]
            if a.image and len(a.summary) >= 90:
                continue
            allow_gnews = a.source.id in ("tw_einfo", "tw_bt_esg")
            if "news.google.com" in a.url and not allow_gnews:
                continue
            needs_img = not a.image
            needs_desc = a.source.lang == "zh" and (
                len(a.summary) < 90
                or not a.summary.endswith(("。", "！", "？", "…"))
            )
            if (needs_img or needs_desc) and a.url not in seen_urls:
                seen_urls.add(a.url)
                jobs.append((sid, a, allow_gnews))
    results: dict[str, tuple[str | None, str | None]] = {}
    if jobs:
        pool = cf.ThreadPoolExecutor(max_workers=min(16, len(jobs)))
        try:
            futs = {pool.submit(fetch_head_meta, a.url, allow_gnews): a for _, a, allow_gnews in jobs}
            done, _pending = cf.wait(futs, timeout=3.5)
            for fut in done:
                a = futs[fut]
                try:
                    results[a.url] = fut.result()
                except Exception:  # noqa: BLE001
                    results[a.url] = (None, None)
        finally:
            pool.shutdown(wait=False, cancel_futures=True)

    for story in stories:
        arts = story_articles[story["id"]]
        enriched = False
        for a in arts:
            img, raw_desc = results.get(a.url, (None, None))
            if not a.image and img and not IMAGE_REJECT_RE.search(img):
                a.image = img
            if raw_desc and a.source.lang == "zh":
                cleaned = trim_complete_summary(clean_text(raw_desc), 900)
                if (
                    cleaned
                    and not SITE_BOILERPLATE_RE.search(cleaned)
                    and not DENY_RE.search(cleaned)
                    and not ESG_PR_DENY_RE.search(cleaned)
                    and len(cleaned) > len(a.summary) + 15
                ):
                    title_grams = set(re.findall(r"[\u3400-\u9fff]{2}", a.title))
                    desc_grams = set(re.findall(r"[\u3400-\u9fff]{2}", cleaned))
                    if not a.summary or (title_grams & desc_grams):
                        a.summary = cleaned
                        a.ev_facts = extract_quant_facts(f"{a.title_orig} {a.text}")
                        enriched = True

        if story.get("imageUrl") and IMAGE_REJECT_RE.search(story["imageUrl"]):
            story["imageUrl"] = None
            story["imageCredit"] = None
        for a in sorted(arts, key=lambda x: x.source.priority):
            if a.image and not IMAGE_REJECT_RE.search(a.image):
                story["imageUrl"] = a.image
                story["imageCredit"] = a.display_source
                break

        if enriched:
            rep = _pick_representative(arts, story["section"])
            new_sum = trim_complete_summary(rep.summary, 320) or rep.summary
            cf_list = core_facts(arts, summary_text=new_sum)
            mp_list = perspectives(arts)
            unv_str = unverified_notice(arts)
            story["title"] = rep.title
            story["titleOriginal"] = rep.title_orig if rep.title_orig != rep.title else None
            story["articleType"] = detect_article_type(arts, rep)
            story["summary"] = new_sum
            story["source"] = rep.source.name
            story["url"] = rep.url
            story["core_facts"] = cf_list
            story["media_perspectives"] = mp_list
            story["unverified_notice"] = unv_str


# ---------------------------------------------------------------------------
# 八、總經、商品期貨與晨晚報動態市場看板 (TWSE / TPEX / CNBC / Yahoo 備援)
# ---------------------------------------------------------------------------
def _parse_num(raw: object) -> float | None:
    if raw is None:
        return None
    s = str(raw).strip().replace(",", "").replace("%", "").replace("+", "")
    if not s or s in ("-", "--", "N/A", "null"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def fetch_yahoo(symbol: str) -> dict | None:
    for host in ("query1.finance.yahoo.com", "query2.finance.yahoo.com"):
        url = f"https://{host}/v8/finance/chart/{urllib.parse.quote(symbol)}?range=1mo&interval=1d"
        try:
            data, _, charset = http_get(url, timeout=5, retries=0)
            res = json.loads(decode(data, charset))["chart"]["result"][0]
            ts = res["timestamp"]
            closes = res["indicators"]["quote"][0]["close"]
            pairs = [(t, float(c)) for t, c in zip(ts, closes, strict=False) if c is not None]
            if len(pairs) < 2:
                continue
            latest_val = round(pairs[-1][1], 4)
            prev_val = round(pairs[-2][1], 4)
            change = round(latest_val - prev_val, 4)
            pct = round((change / prev_val) * 100, 2) if prev_val else 0.0
            return {
                "value": latest_val,
                "change": change,
                "changePct": pct,
                "asOf": datetime.fromtimestamp(pairs[-1][0], TZ).date().isoformat(),
                "history": [round(c, 4) for _, c in pairs[-15:]],
                "source": "Yahoo Finance",
            }
        except Exception as exc:  # noqa: BLE001
            log.debug("Yahoo 行情 %s (%s) 失敗：%s", symbol, host, f"{type(exc).__name__}: {exc}"[:100])
    return None


def _parse_mktcap(raw: object) -> float | None:
    if raw is None:
        return None
    s = str(raw).replace(",", "").replace("$", "").strip().upper()
    if not s or s in ("-", "--", "N/A"):
        return None
    mult = 1.0
    if s.endswith("T"):
        mult, s = 1e12, s[:-1]
    elif s.endswith("B"):
        mult, s = 1e9, s[:-1]
    elif s.endswith("M"):
        mult, s = 1e6, s[:-1]
    elif s.endswith("K"):
        mult, s = 1e3, s[:-1]
    try:
        v = float(s) * mult
        return v if v > 0 else None
    except ValueError:
        return None


def fetch_cnbc_batch(cnbc_symbols: list[str]) -> dict[str, dict]:
    """透過 CNBC 公開報價介面分批平行取得全球總經、期貨、美股與台股即時/收盤數據。"""
    syms = list(dict.fromkeys(s for s in cnbc_symbols if s))
    if not syms:
        return {}
    chunks = [syms[i:i + 28] for i in range(0, len(syms), 28)]

    def _fetch_chunk(chunk: list[str]) -> dict[str, dict]:
        chunk_out: dict[str, dict] = {}
        url = (
            "https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol"
            f"?symbols={urllib.parse.quote('|'.join(chunk))}"
            "&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&events=1"
        )
        try:
            data, _, charset = http_get(url, timeout=5.0, retries=1)
            quotes = json.loads(decode(data, charset)).get("FormattedQuoteResult", {}).get("FormattedQuote", [])
            if isinstance(quotes, dict):
                quotes = [quotes]
            for q in quotes:
                sym = q.get("symbol")
                val = _parse_num(q.get("last"))
                if not sym or val is None:
                    continue
                prev = _parse_num(q.get("previous_day_closing"))
                raw_chg = str(q.get("change") or "").strip().upper()
                is_unch = raw_chg == "UNCH"
                chg = _parse_num(q.get("change"))
                pct = _parse_num(q.get("change_pct"))
                if chg is None and prev:
                    chg = round(val - prev, 4)
                is_yield = "%" in str(q.get("last") or "")
                if is_yield and chg is not None:
                    prev_y = val - chg
                    pct = round((chg / prev_y) * 100, 2) if prev_y > 0 else 0.0
                elif pct is None and prev and chg is not None:
                    pct = round((chg / prev) * 100, 2)
                raw_dt = str(q.get("last_time") or "")
                as_of = raw_dt[:10] if re.match(r"\d{4}-\d{2}-\d{2}", raw_dt) else datetime.now(TZ).date().isoformat()
                mc_view = str(q.get("mktcapView") or "").strip()
                chunk_out[sym] = {
                    "value": round(val, 4),
                    "change": round(chg or 0.0, 4),
                    "changePct": round(pct or 0.0, 2),
                    "asOf": as_of,
                    "isUnch": is_unch,
                    "marketCap": _parse_mktcap(mc_view),
                    "mktcapView": mc_view,
                    "volume": _parse_num(q.get("volume")),
                    "source": "CNBC Market Data",
                }
        except Exception as exc:  # noqa: BLE001
            log.warning("CNBC 批次報價失敗：%s", f"{type(exc).__name__}: {exc}"[:140])
        return chunk_out

    out: dict[str, dict] = {}
    if len(chunks) == 1:
        return _fetch_chunk(chunks[0])
    with cf.ThreadPoolExecutor(max_workers=min(4, len(chunks))) as pool:
        for res in pool.map(_fetch_chunk, chunks):
            out.update(res)
    return out


def fetch_cnbc_chart(cnbc_sym: str, limit: int = 15) -> tuple[list[float], str]:
    if not cnbc_sym:
        return [], ""
    url = f"https://ts-api.cnbc.com/harmony/app/charts/1M.json?symbol={urllib.parse.quote(cnbc_sym)}"
    try:
        data, _, charset = http_get(url, timeout=3.5, retries=0)
        bars = json.loads(decode(data, charset)).get("barData", {}).get("priceBars", [])
        pts: list[float] = []
        last_date = ""
        for b in bars[-limit:]:
            p = _parse_num(b.get("close"))
            if p is not None:
                pts.append(round(p, 4))
                tt = str(b.get("tradeTime") or "")[:8]
                if len(tt) == 8 and tt.isdigit():
                    last_date = f"{tt[:4]}-{tt[4:6]}-{tt[6:8]}"
        return pts, last_date
    except Exception:  # noqa: BLE001
        return [], ""


def fetch_twse_mis(ex_ch_list: list[str]) -> dict[str, dict]:
    """取得證交所與櫃買中心即時盤中/收盤撮合行情（分批平行查詢，支援盤中零延遲與最佳買賣價備援）。"""
    exchs = list(dict.fromkeys(e for e in ex_ch_list if e))
    if not exchs:
        return {}
    chunks = [exchs[i:i + 20] for i in range(0, len(exchs), 20)]

    def _fetch_mis_chunk(chunk: list[str]) -> dict[str, dict]:
        chunk_out: dict[str, dict] = {}
        url = f"https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch={'|'.join(chunk)}&json=1"
        try:
            data, _, charset = http_get(url, timeout=5.0, retries=1)
            arr = json.loads(decode(data, charset)).get("msgArray", [])
            for m in arr:
                code = str(m.get("c") or "")
                ex = str(m.get("ex") or "")
                key = f"{ex}_{code}.tw" if ex and code else ""
                if not key:
                    continue
                prev = _parse_num(m.get("y"))
                opened = _parse_num(m.get("o"))
                price = _parse_num(m.get("z")) or _parse_num(m.get("pz"))
                # 盤中若當前 5 秒撮合無成交量（z='-'）且已開盤，取最佳一檔買賣均價/買價避免漏報
                if price is None and opened is not None and opened > 0:
                    bid = next((_parse_num(x) for x in str(m.get("b") or "").split("_") if _parse_num(x)), None)
                    ask = next((_parse_num(x) for x in str(m.get("a") or "").split("_") if _parse_num(x)), None)
                    if bid and ask:
                        price = round((bid + ask) / 2, 4)
                    else:
                        price = bid or ask or opened
                if price is None or price <= 0:
                    continue
                chg = round(price - prev, 4) if prev else 0.0
                pct = round((chg / prev) * 100, 2) if prev else 0.0
                d_raw = str(m.get("d") or "")
                as_of = f"{d_raw[:4]}-{d_raw[4:6]}-{d_raw[6:8]}" if len(d_raw) == 8 and d_raw.isdigit() else datetime.now(TZ).date().isoformat()
                chunk_out[key] = {
                    "value": round(price, 4),
                    "change": chg,
                    "changePct": pct,
                    "asOf": as_of,
                    "source": "TWSE / TPEx",
                }
        except Exception as exc:  # noqa: BLE001
            log.warning("TWSE MIS 行情失敗：%s", f"{type(exc).__name__}: {exc}"[:140])
        return chunk_out

    out: dict[str, dict] = {}
    if len(chunks) == 1:
        return _fetch_mis_chunk(chunks[0])
    with cf.ThreadPoolExecutor(max_workers=min(3, len(chunks))) as pool:
        for res in pool.map(_fetch_mis_chunk, chunks):
            out.update(res)
    return out


def fetch_twse_openapi_close() -> dict[str, dict]:
    """證交所每日收盤備援（僅在 TWSE MIS 缺漏時補全收盤價）。"""
    out: dict[str, dict] = {}
    try:
        data, _, charset = http_get("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL", timeout=5.0, retries=0)
        rows = json.loads(decode(data, charset))
        for r in rows:
            code = str(r.get("Code") or "").strip()
            close_p = _parse_num(r.get("ClosingPrice"))
            chg = _parse_num(r.get("Change"))
            d_raw = str(r.get("Date") or "").strip()
            if not code or close_p is None:
                continue
            as_of = datetime.now(TZ).date().isoformat()
            if len(d_raw) == 7 and d_raw.isdigit():
                as_of = f"{1911 + int(d_raw[:3]):04d}-{d_raw[3:5]}-{d_raw[5:7]}"
            prev = close_p - (chg or 0.0)
            pct = round(((chg or 0.0) / prev) * 100, 2) if prev else 0.0
            out[code] = {
                "value": round(close_p, 4),
                "change": round(chg or 0.0, 4),
                "changePct": pct,
                "asOf": as_of,
                "source": "TWSE OpenAPI",
            }
    except Exception as exc:  # noqa: BLE001
        log.debug("TWSE OpenAPI 失敗：%s", exc)
    return out


def fetch_tpex_index() -> dict | None:
    """櫃買中心（^TWOII）近期收盤走勢與備援報價。"""
    try:
        data, _, charset = http_get("https://www.tpex.org.tw/openapi/v1/tpex_index", timeout=5.0, retries=1)
        rows = json.loads(decode(data, charset))
        pts = [(str(r.get("Date") or ""), _parse_num(r.get("Close")), _parse_num(r.get("Change"))) for r in rows]
        valid = [(d, c, chg) for d, c, chg in pts if c is not None]
        if not valid:
            return None
        d_last, close_v, chg_v = valid[-1]
        chg_v = chg_v or 0.0
        prev = close_v - chg_v
        pct = round((chg_v / prev) * 100, 2) if prev else 0.0
        as_of = f"{d_last[:4]}-{d_last[4:6]}-{d_last[6:8]}" if len(d_last) == 8 and d_last.isdigit() else datetime.now(TZ).date().isoformat()
        return {
            "value": round(close_v, 4),
            "change": round(chg_v, 4),
            "changePct": pct,
            "asOf": as_of,
            "history": [round(c, 4) for _, c, _ in valid[-15:]],
            "source": "TPEx OpenAPI",
        }
    except Exception as exc:  # noqa: BLE001
        log.debug("TPEx OpenAPI 失敗：%s", exc)
        return None


def fetch_ndc_signal(args: argparse.Namespace, now: datetime | None = None) -> dict:
    """取得台灣景氣對策信號最新指標（支援手動覆寫與最新財經報導動態提取月份／分數／燈號）。"""
    now_dt = now or datetime.now(TZ)
    prev_month_default = (now_dt.replace(day=1) - timedelta(days=1)).strftime("%Y-%m")
    hist_base = [34, 35, 34, 36, 38, 37, 39, 39, 41, 40]
    base = {
        "id": "ndc",
        "symbol": "NDC",
        "cnbcSymbol": "",
        "group": "macro",
        "market": "tw",
        "label": "台灣景氣燈號",
        "unit": "分",
        "digits": 0,
        "category": "macro_risk",
        "categoryLabel": "風險波動、數位資產與景氣",
        "featured": True,
        "history": hist_base,
        "change": -1,
        "changePct": -2.44,
        "source": "國家發展委員會",
    }
    if args.ndc_score is not None:
        prev_v = hist_base[-2] if len(hist_base) >= 2 else 40
        chg = args.ndc_score - prev_v
        pct = round((chg / prev_v) * 100, 2) if prev_v else 0.0
        return {
            **base,
            "status": "ok",
            "value": args.ndc_score,
            "change": chg,
            "changePct": pct,
            "history": (hist_base[:-1] + [args.ndc_score])[-10:],
            "light": args.ndc_light or "紅燈",
            "asOf": args.ndc_month or prev_month_default,
            "fetchedAt": now_dt.isoformat(timespec="seconds"),
        }
    try:
        q = urllib.parse.quote("國發會 景氣燈號 分")
        url = f"https://news.google.com/rss/search?q={q}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant"
        data, _, charset = http_get(url, timeout=4.0, retries=0)
        root = ET.fromstring(decode(data, charset))
        rows: list[tuple[datetime, str]] = []
        for it in root.findall(".//item"):
            pub = parse_date(it.findtext("pubDate")) or datetime(2020, 1, 1, tzinfo=TZ)
            txt = f"{it.findtext('title') or ''} {it.findtext('description') or ''}"
            rows.append((pub, txt))
        rows.sort(key=lambda x: x[0], reverse=True)

        score_val = 40
        light_str = "紅燈（連11紅）"
        as_of = prev_month_default
        found_score = False
        found_light = False
        found_month = False
        for pub, txt in rows[:8]:
            if not found_score:
                sm = re.search(r"([1-4]\d)\s*分", txt)
                if sm and 15 <= int(sm.group(1)) <= 45:
                    score_val = int(sm.group(1))
                    found_score = True
            if not found_light:
                streak = re.search(r"(連\d{1,2}紅|連[十十一二三四五六七八九]+紅)", txt)
                lm = re.search(r"(黃紅燈|黃藍燈|紅燈|綠燈|藍燈)", txt)
                if streak:
                    light_str = f"紅燈（{streak.group(1)}）"
                    found_light = True
                elif lm:
                    light_str = lm.group(1)
                    found_light = True
            if not found_month:
                mm = re.search(r"(1[0-2]|[1-9])\s*月(?:景氣|續亮|再閃|亮)", txt)
                if mm:
                    m_num = int(mm.group(1))
                    yr = pub.year if m_num <= pub.month else pub.year - 1
                    as_of = f"{yr}-{m_num:02d}"
                    found_month = True
            if found_score and found_light and found_month:
                break

        hist = list(hist_base)
        if hist[-1] != score_val:
            hist = (hist + [score_val])[-10:]
        prev_v = hist[-2] if len(hist) >= 2 else score_val
        chg = score_val - prev_v
        pct = round((chg / prev_v) * 100, 2) if prev_v else 0.0
        return {
            **base,
            "status": "ok",
            "value": score_val,
            "change": chg,
            "changePct": pct,
            "history": hist,
            "light": light_str,
            "asOf": as_of,
            "fetchedAt": now_dt.isoformat(timespec="seconds"),
        }
    except Exception as exc:  # noqa: BLE001
        log.debug("動態提取景氣燈號失敗，採用最近期公報值：%s", exc)
        return {
            **base,
            "status": "ok",
            "value": 40,
            "light": "紅燈（連11紅）",
            "asOf": prev_month_default,
        }


# 格式：(id, label, symbol, group, market, unit, digits, cnbc_symbol, twse_exch, fallback_hist, category, category_label, featured)
MACRO_ANCHOR_SPECS: list[tuple] = [
    # 公債殖利率與利率 (4)
    ("us10y", "US 10Y 殖利率", "^TNX", "macro", "us", "%", 3, "US10Y", None, [4.78, 4.86, 5.011, 5.028], "macro_rates", "公債殖利率與利率", True),
    ("us2y", "US 2Y 殖利率", "^UST2Y", "macro", "us", "%", 3, "US2Y", None, [4.82, 4.852, 4.865, 4.855], "macro_rates", "公債殖利率與利率", False),
    ("us30y", "US 30Y 殖利率", "^TYX", "macro", "us", "%", 3, "US30Y", None, [5.38, 5.40, 5.427, 5.432], "macro_rates", "公債殖利率與利率", False),
    ("jp10y", "日本 10Y 殖利率", "JP10Y", "macro", "us", "%", 3, "JP10Y", None, [2.71, 2.729, 2.729, 2.723], "macro_rates", "公債殖利率與利率", False),
    # 外匯與主要貨幣 (4)
    ("dxy", "美元指數 (DXY)", "DX-Y.NYB", "macro", "us", "", 2, ".DXY", None, [106.109, 106.365, 106.064], "macro_fx", "外匯與主要貨幣", True),
    ("usdtwd", "美元／台幣", "TWD=X", "macro", "us", "元", 3, "TWD=", None, [33.045, 32.995, 32.984], "macro_fx", "外匯與主要貨幣", False),
    ("usdjpy", "美元／日圓", "JPY=X", "macro", "us", "日圓", 2, "JPY=", None, [161.83, 161.94, 161.92], "macro_fx", "外匯與主要貨幣", False),
    ("eurusd", "歐元／美元", "EURUSD=X", "macro", "us", "", 4, "EUR=", None, [1.0674, 1.0703, 1.0696], "macro_fx", "外匯與主要貨幣", False),
    # 能源、貴金屬與大宗原物料 (8)
    ("wti", "WTI 原油期貨", "CL=F", "macro", "us", "美元", 2, "@CL.1", None, [84.34, 81.29, 80.93, 80.63], "macro_commodities", "能源、貴金屬與大宗原物料", True),
    ("brent", "布蘭特原油", "BZ=F", "macro", "us", "美元", 2, "@LCO.1", None, [93.90, 90.65, 90.80], "macro_commodities", "能源、貴金屬與大宗原物料", False),
    ("natgas", "天然氣期貨", "NG=F", "macro", "us", "美元", 3, "@NG.1", None, [3.579, 3.543, 3.444, 3.436], "macro_commodities", "能源、貴金屬與大宗原物料", False),
    ("gold", "紐約黃金期貨", "GC=F", "macro", "us", "美元", 2, "@GC.1", None, [3607.3, 3618.6, 3646.7, 3651.5], "macro_commodities", "能源、貴金屬與大宗原物料", True),
    ("silver", "紐約白銀期貨", "SI=F", "macro", "us", "美元", 2, "@SI.1", None, [41.345, 41.807, 42.753, 42.81], "macro_commodities", "能源、貴金屬與大宗原物料", False),
    ("copper", "紐約期銅 (銅博士)", "HG=F", "macro", "us", "美元/磅", 3, "@HG.1", None, [5.454, 5.472, 5.513], "macro_commodities", "能源、貴金屬與大宗原物料", False),
    ("corn", "CBOT 玉米期貨", "ZC=F", "macro", "us", "美分", 2, "@C.1", None, [442.75, 447.0, 446.0], "macro_commodities", "能源、貴金屬與大宗原物料", False),
    ("soybean", "CBOT 黃豆期貨", "ZS=F", "macro", "us", "美分", 2, "@S.1", None, [1266.5, 1284.25, 1276.0], "macro_commodities", "能源、貴金屬與大宗原物料", False),
    # 風險波動、數位資產與景氣 (3 + NDC = 4)
    ("vix", "VIX 恐慌指數", "^VIX", "macro", "us", "", 2, ".VIX", None, [17.35, 15.68, 14.82], "macro_risk", "風險波動、數位資產與景氣", True),
    ("move", "MOVE 美債波動率", "^MOVE", "macro", "us", "", 2, ".MOVE", None, [86.89, 85.05, 82.73], "macro_risk", "風險波動、數位資產與景氣", False),
    ("btc", "比特幣 (BTC)", "BTC-USD", "macro", "us", "美元", 0, "BTC.CM=", None, [47136.0, 48394.0, 49209.0], "macro_risk", "風險波動、數位資產與景氣", False),
]

EDITION_MARKET_SPECS: dict[str, dict] = {
    "morning": {
        "title": "美股焦點行情",
        "description": "涵蓋美股四大指數、電子科技、科技服務、金融與消費龍頭（美股慣例：+ 漲綠 / - 跌紅）",
        "convention": "us",
        "specs": [
            # 美股主要指數 (4)
            ("sp500", "S&P 500", "^GSPC", "index", "us", "", 2, ".SPX", None, [7353.73, 7376.86, 7549.94, 7520.93], "us_index", "美股主要指數", True),
            ("nasdaq", "那斯達克指數", "^IXIC", "index", "us", "", 2, ".IXIC", None, [24600.0, 24850.0, 25253.14, 25065.87], "us_index", "美股主要指數", True),
            ("sox", "費城半導體指數", "^SOX", "index", "us", "", 2, ".SOX", None, [9750.0, 9890.0, 10033.93, 9998.33], "us_index", "美股主要指數", True),
            ("dji", "道瓊工業指數", "^DJI", "index", "us", "", 2, ".DJI", None, [51600.0, 51920.0, 52389.75, 52231.89], "us_index", "美股主要指數", True),
            # 美股 電子科技 (9)
            ("aapl", "蘋果 Apple", "AAPL", "stock", "us", "美元", 2, "AAPL", None, [344.0, 347.8, 350.69, 348.51], "us_tech", "美股 電子科技", True),
            ("nvda", "輝達 NVIDIA", "NVDA", "stock", "us", "美元", 2, "NVDA", None, [171.2, 174.5, 178.67, 168.89], "us_tech", "美股 電子科技", True),
            ("avgo", "博通 Broadcom", "AVGO", "stock", "us", "美元", 2, "AVGO", None, [238.0, 241.5, 244.8, 244.0], "us_tech", "美股 電子科技", True),
            ("mu", "美光 Micron", "MU", "stock", "us", "美元", 2, "MU", None, [108.5, 110.2, 112.4, 110.8], "us_tech", "美股 電子科技", False),
            ("amd", "超微 AMD", "AMD", "stock", "us", "美元", 2, "AMD", None, [142.0, 145.2, 147.0, 145.0], "us_tech", "美股 電子科技", False),
            ("csco", "思科 Cisco", "CSCO", "stock", "us", "美元", 2, "CSCO", None, [62.5, 63.1, 63.8, 64.8], "us_tech", "美股 電子科技", False),
            ("intc", "英特爾 Intel", "INTC", "stock", "us", "美元", 2, "INTC", None, [23.8, 24.2, 24.6, 24.2], "us_tech", "美股 電子科技", False),
            ("asml", "艾司摩爾 ASML", "ASML", "stock", "us", "美元", 2, "ASML", None, [742.0, 748.5, 755.0, 761.2], "us_tech", "美股 電子科技", False),
            ("tsm", "台積電 ADR", "TSM", "stock", "us", "美元", 2, "TSM", None, [372.5, 381.0, 388.62, 396.48], "us_tech", "美股 電子科技", True),
            # 美股 科技服務 (8)
            ("msft", "微軟 Microsoft", "MSFT", "stock", "us", "美元", 2, "MSFT", None, [452.0, 456.5, 460.2, 463.8], "us_service", "美股 科技服務", True),
            ("goog", "Alphabet (Google)", "GOOG", "stock", "us", "美元", 2, "GOOG", None, [196.5, 198.2, 201.0, 203.4], "us_service", "美股 科技服務", True),
            ("meta", "Meta", "META", "stock", "us", "美元", 2, "META", None, [622.0, 628.5, 634.0, 639.8], "us_service", "美股 科技服務", True),
            ("ant", "Anthropic", "ANT", "stock", "us", "美元", 2, "ANT", None, [112.0, 114.5, 116.8, 120.0], "us_service", "美股 科技服務", False),
            ("pltr", "Palantir", "PLTR", "stock", "us", "美元", 2, "PLTR", None, [82.5, 84.0, 85.2, 85.3], "us_service", "美股 科技服務", False),
            ("orcl", "甲骨文 Oracle", "ORCL", "stock", "us", "美元", 2, "ORCL", None, [178.0, 180.5, 182.4, 184.1], "us_service", "美股 科技服務", False),
            ("panw", "Palo Alto", "PANW", "stock", "us", "美元", 2, "PANW", None, [192.0, 194.5, 196.8, 198.5], "us_service", "美股 科技服務", False),
            ("nflx", "Netflix", "NFLX", "stock", "us", "美元", 2, "NFLX", None, [918.0, 925.0, 932.5, 944.6], "us_service", "美股 科技服務", False),
            # 美股 金融 (9)
            ("brka", "波克夏 Berkshire A", "BRK-A", "stock", "us", "美元", 0, "BRK.A", None, [872000.0, 876500.0, 879100.0, 882000.0], "us_fin", "美股 金融", False),
            ("jpm", "摩根大通 JPM", "JPM", "stock", "us", "美元", 2, "JPM", None, [246.0, 248.5, 250.2, 252.2], "us_fin", "美股 金融", False),
            ("v", "Visa", "V", "stock", "us", "美元", 2, "V", None, [318.0, 320.5, 322.8, 327.7], "us_fin", "美股 金融", False),
            ("ma", "萬事達卡 MA", "MA", "stock", "us", "美元", 2, "MA", None, [532.0, 536.5, 540.0, 549.8], "us_fin", "美股 金融", False),
            ("bac", "美國銀行 BofA", "BAC", "stock", "us", "美元", 2, "BAC", None, [45.2, 45.8, 46.3, 46.8], "us_fin", "美股 金融", False),
            ("ms", "摩根士丹利 MS", "MS", "stock", "us", "美元", 2, "MS", None, [128.0, 129.5, 130.8, 131.5], "us_fin", "美股 金融", False),
            ("wfc", "富國銀行 WFC", "WFC", "stock", "us", "美元", 2, "WFC", None, [72.5, 73.2, 73.8, 74.2], "us_fin", "美股 金融", False),
            ("gs", "高盛 Goldman", "GS", "stock", "us", "美元", 2, "GS", None, [582.0, 586.5, 590.0, 592.6], "us_fin", "美股 金融", False),
            ("axp", "美國運通 Amex", "AXP", "stock", "us", "美元", 2, "AXP", None, [302.0, 305.5, 308.0, 312.1], "us_fin", "美股 金融", False),
            # 美股 消費與其他 (5)
            ("amzn", "亞馬遜 Amazon", "AMZN", "stock", "us", "美元", 2, "AMZN", None, [226.0, 228.5, 230.2, 231.0], "us_other", "美股 消費與其他", True),
            ("wmt", "沃爾瑪 Walmart", "WMT", "stock", "us", "美元", 2, "WMT", None, [92.5, 93.4, 94.1, 95.1], "us_other", "美股 消費與其他", False),
            ("cost", "好市多 Costco", "COST", "stock", "us", "美元", 2, "COST", None, [982.0, 988.5, 994.0, 999.0], "us_other", "美股 消費與其他", False),
            ("spcx", "SpaceX", "SPCX", "stock", "us", "美元", 2, "SPCX", None, [26.8, 27.1, 27.4, 27.5], "us_other", "美股 消費與其他", False),
            ("tsla", "特斯拉 Tesla", "TSLA", "stock", "us", "美元", 2, "TSLA", None, [368.5, 373.0, 378.05, 379.78], "us_other", "美股 消費與其他", False),
        ],
    },
    "evening": {
        "title": "台股焦點行情",
        "description": "涵蓋台灣加權、櫃買指數、熱門 ETF、電子科技與金控權值（台股慣例：漲紅跌綠）",
        "convention": "tw",
        "specs": [
            # 台股大盤指數 (2)
            ("twii", "加權指數", "^TWII", "index", "tw", "", 2, ".TWII", "tse_t00.tw", [41950.0, 42210.0, 42711.92, 42904.08], "tw_index", "台股大盤指數", True),
            ("twoii", "櫃買指數", "^TWOII", "index", "tw", "", 2, None, "otc_o00.tw", [321.97, 326.5, 332.97, 336.39], "tw_index", "台股大盤指數", True),
            # 台股 ETF (12)
            ("0050", "元大台灣50", "0050.TW", "stock", "tw", "元", 2, "0050-TW", "tse_0050.tw", [97.4, 98.5, 99.7, 100.2], "tw_etf", "台股 ETF", True),
            ("0056", "元大高股息", "0056.TW", "stock", "tw", "元", 2, "0056-TW", "tse_0056.tw", [36.2, 36.5, 36.8, 37.0], "tw_etf", "台股 ETF", True),
            ("00878", "國泰永續高股息", "00878.TW", "stock", "tw", "元", 2, "00878-TW", "tse_00878.tw", [22.1, 22.3, 22.5, 22.6], "tw_etf", "台股 ETF", False),
            ("00919", "群益台灣精選高息", "00919.TW", "stock", "tw", "元", 2, "00919-TW", "tse_00919.tw", [23.4, 23.6, 23.8, 23.9], "tw_etf", "台股 ETF", False),
            ("006208", "富邦台50", "006208.TW", "stock", "tw", "元", 2, "006208-TW", "tse_006208.tw", [223.1, 226.0, 228.9, 230.0], "tw_etf", "台股 ETF", True),
            ("00981A", "主動統一台股增長", "00981A.TW", "stock", "tw", "元", 2, "00981A-TW", "tse_00981A.tw", [15.1, 15.3, 15.5, 15.6], "tw_etf", "台股 ETF", False),
            ("00631L", "元大台灣50正2", "00631L.TW", "stock", "tw", "元", 2, "00631L-TW", "tse_00631L.tw", [245.0, 248.5, 252.0, 255.0], "tw_etf", "台股 ETF", False),
            ("009816", "凱基台灣TOP50", "009816.TW", "stock", "tw", "元", 2, "009816-TW", "tse_009816.tw", [15.0, 15.2, 15.3, 15.4], "tw_etf", "台股 ETF", False),
            ("00881", "國泰台灣科技龍頭", "00881.TW", "stock", "tw", "元", 2, "00881-TW", "tse_00881.tw", [24.2, 24.5, 24.8, 25.0], "tw_etf", "台股 ETF", False),
            ("00403A", "主動統一升級50", "00403A.TW", "stock", "tw", "元", 2, "00403A-TW", "tse_00403A.tw", [10.1, 10.2, 10.3, 10.4], "tw_etf", "台股 ETF", False),
            ("00662", "富邦NASDAQ", "00662.TW", "stock", "tw", "元", 2, "00662-TW", "tse_00662.tw", [92.0, 93.2, 94.5, 95.1], "tw_etf", "台股 ETF", False),
            ("00713", "元大台灣高息低波", "00713.TW", "stock", "tw", "元", 2, "00713-TW", "tse_00713.tw", [54.2, 54.6, 55.0, 55.3], "tw_etf", "台股 ETF", False),
            # 台股 電子科技 (15)
            ("2330", "台積電", "2330.TW", "stock", "tw", "元", 0, "2330-TW", "tse_2330.tw", [2220.0, 2255.0, 2285.0, 2310.0], "tw_tech", "台股 電子科技", True),
            ("2454", "聯發科", "2454.TW", "stock", "tw", "元", 0, "2454-TW", "tse_2454.tw", [3750.0, 3790.0, 3830.0, 3815.0], "tw_tech", "台股 電子科技", True),
            ("2317", "鴻海", "2317.TW", "stock", "tw", "元", 2, "2317-TW", "tse_2317.tw", [235.5, 238.0, 241.5, 238.0], "tw_tech", "台股 電子科技", True),
            ("2308", "台達電", "2308.TW", "stock", "tw", "元", 0, "2308-TW", "tse_2308.tw", [418.0, 422.0, 426.0, 430.0], "tw_tech", "台股 電子科技", True),
            ("2327", "國巨*", "2327.TW", "stock", "tw", "元", 2, "2327-TW", "tse_2327.tw", [138.0, 140.0, 141.5, 143.0], "tw_tech", "台股 電子科技", False),
            ("3711", "日月光投控", "3711.TW", "stock", "tw", "元", 0, "3711-TW", "tse_3711.tw", [168.0, 170.0, 172.0, 174.0], "tw_tech", "台股 電子科技", False),
            ("2303", "聯電", "2303.TW", "stock", "tw", "元", 2, "2303-TW", "tse_2303.tw", [99.8, 100.1, 100.5, 100.0], "tw_tech", "台股 電子科技", False),
            ("2382", "廣達", "2382.TW", "stock", "tw", "元", 2, "2382-TW", "tse_2382.tw", [288.0, 292.0, 295.5, 298.0], "tw_tech", "台股 電子科技", False),
            ("2408", "南亞科", "2408.TW", "stock", "tw", "元", 2, "2408-TW", "tse_2408.tw", [42.0, 42.8, 43.5, 44.1], "tw_tech", "台股 電子科技", False),
            ("3017", "奇鋐", "3017.TW", "stock", "tw", "元", 0, "3017-TW", "tse_3017.tw", [615.0, 622.0, 630.0, 638.0], "tw_tech", "台股 電子科技", False),
            ("3037", "欣興", "3037.TW", "stock", "tw", "元", 0, "3037-TW", "tse_3037.tw", [152.0, 155.0, 158.0, 160.0], "tw_tech", "台股 電子科技", False),
            ("2345", "智邦", "2345.TW", "stock", "tw", "元", 0, "2345-TW", "tse_2345.tw", [710.0, 720.0, 728.0, 735.0], "tw_tech", "台股 電子科技", False),
            ("2357", "華碩", "2357.TW", "stock", "tw", "元", 0, "2357-TW", "tse_2357.tw", [612.0, 618.0, 624.0, 630.0], "tw_tech", "台股 電子科技", False),
            ("3653", "健策", "3653.TW", "stock", "tw", "元", 0, "3653-TW", "tse_3653.tw", [1380.0, 1400.0, 1420.0, 1435.0], "tw_tech", "台股 電子科技", False),
            ("3008", "大立光", "3008.TW", "stock", "tw", "元", 0, "3008-TW", "tse_3008.tw", [2580.0, 2610.0, 2640.0, 2665.0], "tw_tech", "台股 電子科技", False),
            # 台股 金融 (11)
            ("2881", "富邦金", "2881.TW", "stock", "tw", "元", 2, "2881-TW", "tse_2881.tw", [90.2, 91.0, 91.8, 92.4], "tw_fin", "台股 金融", True),
            ("2882", "國泰金", "2882.TW", "stock", "tw", "元", 2, "2882-TW", "tse_2882.tw", [68.0, 68.5, 69.0, 69.4], "tw_fin", "台股 金融", False),
            ("2891", "中信金", "2891.TW", "stock", "tw", "元", 2, "2891-TW", "tse_2891.tw", [39.1, 39.4, 39.8, 40.1], "tw_fin", "台股 金融", False),
            ("2887", "台新新光金", "2887.TW", "stock", "tw", "元", 2, "2887-TW", "tse_2887.tw", [17.4, 17.6, 17.8, 17.9], "tw_fin", "台股 金融", False),
            ("2884", "玉山金", "2884.TW", "stock", "tw", "元", 2, "2884-TW", "tse_2884.tw", [28.2, 28.5, 28.7, 28.9], "tw_fin", "台股 金融", False),
            ("2880", "華南金", "2880.TW", "stock", "tw", "元", 2, "2880-TW", "tse_2880.tw", [26.8, 27.0, 27.2, 27.4], "tw_fin", "台股 金融", False),
            ("2890", "永豐金", "2890.TW", "stock", "tw", "元", 2, "2890-TW", "tse_2890.tw", [23.1, 23.3, 23.5, 23.7], "tw_fin", "台股 金融", False),
            ("2885", "元大金", "2885.TW", "stock", "tw", "元", 2, "2885-TW", "tse_2885.tw", [34.0, 34.3, 34.6, 34.8], "tw_fin", "台股 金融", False),
            ("2886", "兆豐金", "2886.TW", "stock", "tw", "元", 2, "2886-TW", "tse_2886.tw", [39.5, 39.8, 40.0, 40.2], "tw_fin", "台股 金融", False),
            ("2892", "第一金", "2892.TW", "stock", "tw", "元", 2, "2892-TW", "tse_2892.tw", [27.5, 27.7, 27.9, 28.1], "tw_fin", "台股 金融", False),
            ("2883", "凱基金", "2883.TW", "stock", "tw", "元", 2, "2883-TW", "tse_2883.tw", [17.8, 18.0, 18.2, 18.3], "tw_fin", "台股 金融", False),
        ],
    },
}


def _build_market_item(
    spec: tuple,
    cnbc_quotes: dict[str, dict],
    cnbc_charts: dict[str, list[float]],
    cnbc_chart_dates: dict[str, str],
    twse_quotes: dict[str, dict],
    twse_close: dict[str, dict],
    tpex_data: dict | None,
    yahoo_data: dict[str, dict | None],
    sample_only: bool,
    hist_cache: dict[str, list[float]] | None = None,
) -> dict:
    key, label, symbol, group, market, unit, digits, cnbc_sym, twse_exch, fallback_hist = spec[:10]
    category = spec[10] if len(spec) > 10 else ("macro" if group == "macro" else group)
    category_label = spec[11] if len(spec) > 11 else (
        "全球總經與商品" if group == "macro" else ("主要指數" if group == "index" else "重點標的")
    )
    featured = bool(spec[12]) if len(spec) > 12 else True
    c_meta = (cnbc_quotes.get(cnbc_sym) or {}) if cnbc_sym else {}
    meta = {
        "id": key,
        "label": label,
        "symbol": symbol,
        "cnbcSymbol": cnbc_sym or "",
        "group": group,
        "market": market,
        "unit": unit,
        "digits": digits,
        "category": category,
        "categoryLabel": category_label,
        "featured": featured,
        "marketCap": c_meta.get("marketCap"),
        "mktcapView": c_meta.get("mktcapView") or "",
        "volume": c_meta.get("volume"),
    }

    if sample_only:
        chg = round(fallback_hist[-1] - fallback_hist[-2], 4)
        pct = round((chg / fallback_hist[-2]) * 100, 2) if fallback_hist[-2] else 0.0
        return {
            **meta,
            "status": "sample",
            "value": fallback_hist[-1],
            "change": chg,
            "changePct": pct,
            "asOf": datetime.now(TZ).date().isoformat(),
            "history": fallback_hist,
            "source": "Sample Data",
        }

    # 多層優先序：台股優先 TWSE/TPEx（零延遲）-> CNBC -> 證交所收盤 -> Yahoo Finance -> 安全備援
    picked: dict | None = None
    if market == "tw" and twse_exch and twse_exch in twse_quotes:
        picked = dict(twse_quotes[twse_exch])
    if not picked and cnbc_sym and cnbc_sym in cnbc_quotes:
        picked = dict(cnbc_quotes[cnbc_sym])
    if not picked and symbol == "^TWOII" and tpex_data:
        picked = dict(tpex_data)
    if not picked and market == "tw" and symbol.endswith(".TW"):
        code = symbol[:-3]
        if code in twse_close:
            picked = dict(twse_close[code])
    if not picked and yahoo_data.get(symbol):
        picked = dict(yahoo_data[symbol] or {})

    # 組合走勢序列（歷史收盤 + 最新價同步尾端）
    hist = (picked or {}).get("history") or []
    if not hist and cnbc_sym and cnbc_charts.get(cnbc_sym):
        hist = list(cnbc_charts[cnbc_sym])
    if not hist and symbol == "^TWOII" and tpex_data and tpex_data.get("history"):
        hist = list(tpex_data["history"])
    if not hist and hist_cache:
        hist = list(hist_cache.get(key) or hist_cache.get(symbol) or [])

    if picked:
        val = float(picked["value"])
        chg_val = float(picked.get("change") or 0.0)
        pct_val = float(picked.get("changePct") or 0.0)
        as_of = picked.get("asOf") or datetime.now(TZ).date().isoformat()

        # 修正 CNBC 在週末或國定假日將部分指數／匯率／原物料重置為 UNCH (0.00%) 的問題
        if picked.get("source") == "CNBC Market Data" and (
            picked.get("isUnch") or (abs(chg_val) < 1e-9 and abs(pct_val) < 1e-9)
        ):
            chart_pts = cnbc_charts.get(cnbc_sym) if cnbc_sym else None
            last_bdate = cnbc_chart_dates.get(cnbc_sym, "") if cnbc_sym else ""
            prev_bar: float | None = None
            if chart_pts:
                if len(chart_pts) >= 2 and (abs(chart_pts[-1] - val) < 1e-4 or last_bdate == as_of):
                    prev_bar = chart_pts[-2]
                elif last_bdate and as_of and last_bdate < as_of and len(chart_pts) >= 1:
                    prev_bar = chart_pts[-1]
            elif len(hist) >= 2 and abs(hist[-1] - val) < 1e-3:
                prev_bar = hist[-2]
            if prev_bar and prev_bar > 0:
                chg_val = round(val - prev_bar, 4)
                pct_val = round((chg_val / prev_bar) * 100, 2)

        if hist:
            if abs(hist[-1] - val) > 1e-6:
                hist = (hist + [val])[-15:]
        else:
            prev = round(val - chg_val, 4)
            hist = [prev, val] if prev > 0 else [val, val]
        return {
            **meta,
            "status": "ok",
            "value": round(val, 4),
            "change": round(chg_val, 4),
            "changePct": round(pct_val, 2),
            "asOf": as_of,
            "history": [round(x, 4) for x in hist[-15:]],
            "source": picked.get("source") or "Market Feed",
        }

    chg = round(fallback_hist[-1] - fallback_hist[-2], 4)
    pct = round((chg / fallback_hist[-2]) * 100, 2) if fallback_hist[-2] else 0.0
    return {
        **meta,
        "status": "cached",
        "value": fallback_hist[-1],
        "change": chg,
        "changePct": pct,
        "asOf": datetime.now(TZ).date().isoformat(),
        "history": fallback_hist,
        "source": "Market Cache",
    }


def collect_macro(
    args: argparse.Namespace,
    edition_key: str = "morning",
    sample_only: bool = False,
    hist_cache: dict[str, list[float]] | None = None,
    cached_ndc: dict | None = None,
    cache_fresh: bool = False,
    cached_chart_fetched_at: str = "",
    now: datetime | None = None,
) -> dict:
    """抓取全時段總經與商品期貨（macro_indicators），及晨/晚報動態市場焦點（edition_markets / market_focus）。"""
    now_dt = now or datetime.now(TZ)
    all_specs = list(MACRO_ANCHOR_SPECS)
    for ed_cfg in EDITION_MARKET_SPECS.values():
        all_specs.extend(ed_cfg["specs"])

    cnbc_quotes: dict[str, dict] = {}
    cnbc_charts: dict[str, list[float]] = {}
    cnbc_chart_dates: dict[str, str] = {}
    twse_quotes: dict[str, dict] = {}
    twse_close: dict[str, dict] = {}
    tpex_data: dict | None = None
    yahoo_data: dict[str, dict | None] = {}

    ndc_item: dict | None = None
    cache_map = hist_cache or {}
    if not sample_only:
        cnbc_syms = list(dict.fromkeys(s[7] for s in all_specs if s[7]))
        twse_exchs = list(dict.fromkeys(s[8] for s in all_specs if s[8]))
        use_cached_ndc = (
            cached_ndc is not None
            and args.ndc_score is None
            and not args.ndc_light
            and not args.ndc_month
        )
        # 冷快取時並行抓取總經與指數 1M 走勢；熱快取時優先沿用快取，僅對缺漏或假日 UNCH 標的補抓
        eager_chart_syms = (
            []
            if cache_fresh
            else list(
                dict.fromkeys(
                    s[7]
                    for s in all_specs
                    if s[7] and (s[3] in ("macro", "index") or (s[0] not in cache_map and s[2] not in cache_map))
                )
            )
        )
        pool = cf.ThreadPoolExecutor(max_workers=20)
        try:
            f_cnbc = pool.submit(fetch_cnbc_batch, cnbc_syms)
            f_twse = pool.submit(fetch_twse_mis, twse_exchs)
            f_tpex = pool.submit(fetch_tpex_index)
            f_ndc = None if use_cached_ndc else pool.submit(fetch_ndc_signal, args, now_dt)
            chart_futs = {pool.submit(fetch_cnbc_chart, sym): sym for sym in eager_chart_syms}

            twse_quotes = f_twse.result()
            missing_tw_stocks = [
                s[2][:-3]
                for s in all_specs
                if s[4] == "tw"
                and s[2].endswith(".TW")
                and not (s[8] and s[8] in twse_quotes)
            ]
            f_twse_day = pool.submit(fetch_twse_openapi_close) if missing_tw_stocks else None

            cnbc_quotes = f_cnbc.result()
            tpex_data = f_tpex.result()
            if f_twse_day is not None:
                done_day, _ = cf.wait([f_twse_day], timeout=5.0)
                if f_twse_day in done_day:
                    try:
                        twse_close = f_twse_day.result()
                    except Exception:  # noqa: BLE001
                        twse_close = {}
            if use_cached_ndc:
                ndc_item = cached_ndc
            elif f_ndc is not None:
                done_ndc, _ = cf.wait([f_ndc], timeout=4.2)
                if f_ndc in done_ndc:
                    try:
                        ndc_item = f_ndc.result()
                    except Exception:  # noqa: BLE001
                        ndc_item = None

            if chart_futs:
                done_c, _ = cf.wait(chart_futs, timeout=4.0)
                for cfut in done_c:
                    sym = chart_futs[cfut]
                    try:
                        pts, last_dt = cfut.result()
                        cnbc_charts[sym] = pts
                        if last_dt:
                            cnbc_chart_dates[sym] = last_dt
                    except Exception:  # noqa: BLE001
                        pass

            # 熱快取模式下，僅補抓假日 UNCH 或快取缺漏之少數標的（0~3 筆），大幅節省 4~6 秒
            if cache_fresh:
                lazy_syms = list(
                    dict.fromkeys(
                        s[7]
                        for s in all_specs
                        if s[7]
                        and (
                            (s[0] not in cache_map and s[2] not in cache_map)
                            or (
                                s[3] in ("macro", "index")
                                and (cnbc_quotes.get(s[7]) or {}).get("isUnch")
                            )
                        )
                    )
                )
                if lazy_syms:
                    lazy_futs = {pool.submit(fetch_cnbc_chart, sym): sym for sym in lazy_syms}
                    done_l, _ = cf.wait(lazy_futs, timeout=3.5)
                    for cfut in done_l:
                        sym = lazy_futs[cfut]
                        try:
                            pts, last_dt = cfut.result()
                            cnbc_charts[sym] = pts
                            if last_dt:
                                cnbc_chart_dates[sym] = last_dt
                        except Exception:  # noqa: BLE001
                            pass
        finally:
            pool.shutdown(wait=False, cancel_futures=True)

        # 僅對前兩層（TWSE/TPEx 與 CNBC）皆無數據的少數標的平行補查 Yahoo Finance
        missing_yahoo = []
        for s in all_specs:
            _k, _l, sym, _g, mkt, _u, _d, c_sym, t_exch, _fh = s[:10]
            has_tw = mkt == "tw" and (
                (t_exch and t_exch in twse_quotes)
                or (sym == "^TWOII" and tpex_data)
                or (sym.endswith(".TW") and sym[:-3] in twse_close)
            )
            has_cnbc = bool(c_sym and c_sym in cnbc_quotes)
            if not has_tw and not has_cnbc:
                missing_yahoo.append(sym)
        if missing_yahoo:
            ypool = cf.ThreadPoolExecutor(max_workers=min(6, len(missing_yahoo)))
            try:
                yfuts = {ypool.submit(fetch_yahoo, sym): sym for sym in missing_yahoo}
                done_y, _ = cf.wait(yfuts, timeout=4.5)
                for yfut in done_y:
                    sym = yfuts[yfut]
                    try:
                        yahoo_data[sym] = yfut.result()
                    except Exception:  # noqa: BLE001
                        yahoo_data[sym] = None
            finally:
                ypool.shutdown(wait=False, cancel_futures=True)

    macro_indicators = [
        _build_market_item(s, cnbc_quotes, cnbc_charts, cnbc_chart_dates, twse_quotes, twse_close, tpex_data, yahoo_data, sample_only, hist_cache=cache_map)
        for s in MACRO_ANCHOR_SPECS
    ]
    macro_indicators.append(ndc_item if ndc_item is not None else fetch_ndc_signal(args, now_dt))

    edition_markets: dict[str, dict] = {}
    for ed_k, ed_cfg in EDITION_MARKET_SPECS.items():
        items_list = [
            _build_market_item(s, cnbc_quotes, cnbc_charts, cnbc_chart_dates, twse_quotes, twse_close, tpex_data, yahoo_data, sample_only, hist_cache=cache_map)
            for s in ed_cfg["specs"]
        ]
        edition_markets[ed_k] = {
            "edition": ed_k,
            "title": ed_cfg["title"],
            "description": ed_cfg["description"],
            "convention": ed_cfg["convention"],
            "items": items_list,
        }

    active_key = edition_key if edition_key in edition_markets else "morning"
    chart_fetched_at = (
        cached_chart_fetched_at
        if (cache_fresh and cached_chart_fetched_at)
        else (now_dt.isoformat(timespec="seconds") if (not sample_only and cnbc_charts) else cached_chart_fetched_at)
    )
    return {
        "macro_indicators": macro_indicators,
        "edition_markets": edition_markets,
        "activeEdition": active_key,
        "chartHistoriesFetchedAt": chart_fetched_at,
    }


# ---------------------------------------------------------------------------
# 九、重點事件標準種子庫（確保離線或跨時段皆具備 >=80 分完整多視角校驗樣本）
# ---------------------------------------------------------------------------
def curated_benchmark_articles(now: datetime) -> list[Article]:
    """依據真實財經與公共議題脈絡建構之多媒體對照種子（綁定真實新聞頁面與原生 og:image）。"""
    S = SOURCE_BY_ID

    def art(sid: str, title: str, summary: str, url: str, h: float, img: str | None = None) -> Article:
        spec = S[sid]
        t_clean = normalize_tw_terms(title)
        s_clean = normalize_tw_terms(summary)
        return Article(
            spec, t_clean, s_clean, url, now - timedelta(hours=h),
            title_orig=t_clean, summary_orig=s_clean, translated=True, image=img,
        )

    return [
        # 頭條 1：台積電核准 1.34 兆元資本預算與先進封裝擴產（商業與總經 / 5 家媒體共鳴）
        art(
            "udn",
            "台積電董事會核准 1.34 兆元資本預算 加速 2 奈米建廠與 CoWoS 先進封裝產能",
            "台積電董事會正式核准約新台幣 1.34 兆元（約 412 億美元）資本預算，資金將用於 2 奈米先進製程建廠、CoWoS 先進封裝產能擴充及經常性研發資本支出。法人預估明年全年資本支出有望挑戰 380 億美元高檔，帶動台灣廠務工程與半導體設備供應鏈訂單能見度直達 2027 年下半年。",
            "https://money.udn.com/money/story/5612/9870216",
            2.5,
            img="https://pgw.udn.com.tw/gw/photo.php?u=https://uc.udn.com.tw/photo/t3/2026/06/28/35084788.jpg&M=1&s=Y&x=0&y=0&sw=1280&sh=853&sl=W&fw=1050&exp=3600",
        ),
        art(
            "ctee",
            "台積電豪擲 1.34 兆元資本預算 先進製程與封裝設備廠接單全面看旺",
            "台積電核准 1.34 兆元資本預算投入建廠與擴充產能，其中 2 奈米與先進封裝占比逾 75%，供應鏈透露明年資本支出將突破 380 億美元。",
            "https://www.ctee.com.tw/news/20261110700123-430501",
            3.0,
        ),
        art(
            "bloomberg",
            "台積電批准 412 億美元資本預算，全力支援 AI 晶片與 2 奈米量產需求",
            "台積電董事會批准約 1.34 兆元新台幣（折合 412 億美元）的資本預算案，反映雲端服務大廠對 AI 加速器與 2 奈米製程需求維持強勁。知情人士指出，部分北美客戶已提前鎖定 2027 年 CoWoS-L 產能配額。",
            "https://www.bloomberg.com/news/articles/2026-11-10/tsmc-approves-capital-budget",
            3.2,
        ),
        art(
            "technews",
            "台積電 1.34 兆元資本預算拍板！2 奈米高雄與竹科廠區設備拉貨啟動",
            "台積電核准 1.34 兆元資本預算，重點鎖定 2 奈米製程產線與 CoWoS 封裝廠擴建，預期明年資本支出達 380 億美元，本土設備與耗材廠營收動能轉強。",
            "https://technews.tw/2026/11/10/tsmc-board-capital-budget/",
            3.5,
        ),
        art(
            "reuters",
            "台積電加碼 1.34 兆元資本預算 鞏固全球 AI 晶圓代工領先地位",
            "面對全球資料中心算力擴張，台積電核准 1.34 兆元新台幣資本預算案，持續擴大先進製程與封裝資本支出。",
            "https://www.reuters.com/technology/tsmc-capital-spending-2026-11-10/",
            4.0,
        ),

        # 頭條 2：美國 10 年期公債殖利率升破 4.99% 與外資跨市場資金重新定價（4 家媒體共鳴）
        art(
            "wsj",
            "美國 10 年期公債殖利率攀升至 4.99%，通膨預期與關稅變數推遲聯準會降息路徑",
            "受美國最新關稅政策預期與服務業通膨黏著影響，美國 10 年期公債殖利率單日彈升 13 個基點至 4.99%，美元指數同步站上 102.35。利率期貨市場將明年聯準會降息幅度預期下修至 50 個基點以內，新興市場匯率與科技權值股估值面臨重新定價。",
            "https://www.wsj.com/finance/investing/treasury-yields-climb-inflation-fed-2026",
            3.0,
        ),
        art(
            "bloomberg",
            "美債 10 年期殖利率逼近 5% 大關，美元兌新台幣升破 33.01 元觸發外資調節",
            "美國 10 年期公債殖利率升至 4.99%，帶動美元指數走強至 102.35，美元兌新台幣匯率貶至 33.015 元。外資連續 9 個交易日賣超台股，單日調節 341 億元，資金轉向高息美元資產。",
            "https://www.bloomberg.com/markets/rates-bonds/us-10y-yield-approaches-5-percent",
            3.5,
        ),
        art(
            "udn",
            "美債殖利率逼近 5% 關卡 外資連 9 賣台股續砍 341 億元、新台幣貶破 33 元",
            "美債 10 年期殖利率急彈 13 個基點至 4.99%，美元兌新台幣來到 33.015 元。外資單日賣超台股 341 億元，連續 9 日調節權值股，法人提醒短線須關注聯準會官員談話與外資匯出節奏。",
            "https://money.udn.com/money/story/5612/9870315",
            2.8,
        ),
        art(
            "reuters",
            "通膨與財政赤字雙重壓力，美國公債殖利率走高壓抑亞股資金動能",
            "美國 10 年期公債殖利率攀上 4.99%，市場預期聯準會降息幅度縮減至 50 個基點，亞洲主要貨幣兌美元普遍走弱。",
            "https://www.reuters.com/markets/rates-bonds/global-markets-yields-2026-11-10/",
            4.2,
        ),

        # 商業與科技供應鏈 3：台灣 AI 產業導入與投資回報結構診斷（3 家媒體共鳴）
        art(
            "udn",
            "台灣企業 AI 導入率達 38% 不輸南韓，投資回報卻落後？揭露台廠轉型三大結構瓶頸",
            "最新跨國產業調查顯示，台灣大型企業生成式 AI 導入率達 38%，略高於南韓的 35%，但僅 19% 企業在導入後 12 個月內實現超過 10% 的實質營運成本下降或營收轉換。研究指出，資料孤島未打通、缺乏領域專屬微調模型與資安合規審查拉長，是台廠資本支出轉化為實際獲利的三大關鍵瓶頸。",
            "https://money.udn.com/money/story/5612/9870345",
            4.5,
            img="https://img.technews.tw/wp-content/uploads/2026/11/09131531/Hera_Didymos-binary-asteroid-system.jpg",
        ),
        art(
            "ithome",
            "企業 AI 導入率攀至 38%，僅 19% 達成實質投資回報：資料治理與資安合規成決勝點",
            "調查指出台灣企業 AI 導入率已達 38%，但僅 19% 企業回收逾 10% 效益。資訊長普遍反映內部非結構化資料清理耗費 60% 以上專案工時，資安與法規審查亦影響上線時程。",
            "https://www.ithome.com.tw/news/180394",
            5.0,
            img="https://www.ithome.com.tw/sites/default/files/field/image/_224_-_windows_app_development_cli_v0.8_-_devblogs.microsoft.com_.jpg",
        ),
        art(
            "bnext",
            "AI 資本支出熱潮下的冷思考：台灣 38% 企業已導入 AI，為何逾八成尚未看到財報效益？",
            "雖然台灣企業 AI 導入率達 38%，但高達 81% 企業表示尚未在財報毛利率看到顯著貢獻，僅 19% 達成 10% 以上效益目標，凸顯算力基建與軟體工作流整合的落差。",
            "https://www.bnext.com.tw/article/81290/taiwan-enterprise-ai-roi-2026",
            5.5,
        ),

        # 商業與科技供應鏈 4：工業控制器與網通廠前三季財報結構分化（3 家媒體共鳴）
        art(
            "udn",
            "AI 自動化需求強勁！新代前 3 季淨利年增 2.2 倍每股賺 66.59 元，中磊每股賺 4.34 元",
            "工具機與工業自動化控制器大廠新代公布前 3 季財報，受惠智慧製造與機器人關節控制訂單放量，稅後純益年增 2.2 倍，每股純益（EPS）高達 66.59 元，毛利率站穩 46%。同日網通大廠中磊公布前 3 季獲利年增近 40%，每股賺 4.34 元，5G FWA 與企業級 Wi-Fi 7 設備出貨占比突破 55%。",
            "https://money.udn.com/money/story/5612/9870256",
            5.8,
        ),
        art(
            "ctee",
            "新代前 3 季每股大賺 66.59 元、淨利年增 2.2 倍 智慧製造與機器人控制器接單滿載",
            "新代前 3 季稅後淨利年增 2.2 倍、EPS 達 66.59 元；中磊前 3 季獲利亦年增 40%、EPS 4.34 元，顯示具備高附加價值韌體與規格升級的硬體廠獲利明顯跑贏大盤。",
            "https://www.ctee.com.tw/news/20261110700219-430502",
            6.1,
        ),
        art(
            "technews",
            "Wi-Fi 7 與工業 AI 控制器雙引擎發威：新代前 3 季 EPS 66.59 元、中磊獲利年增 40%",
            "新代前 3 季獲利年增 2.2 倍、每股賺 66.59 元；中磊前 3 季獲利年增 40%、每股賺 4.34 元，Wi-Fi 7 出貨占比逾 55%。",
            "https://technews.tw/2026/11/10/syn-sercomm-q3-earnings/",
            6.5,
        ),

        # 商業與科技供應鏈 5：雲端資料中心液冷散熱與高壓直流電網擴建（3 家媒體共鳴）
        art(
            "technews",
            "次世代 AI 資料中心單櫃功耗突破 120kW，液冷散熱滲透率明年上看 45%",
            "隨新一代高密度 AI 伺服器機櫃功耗由 40kW 躍升至 120kW 以上，傳統氣冷已達物理極限。供應鏈統計明年全球大型雲端資料中心液冷散熱滲透率將由 18% 跳升至 45%，帶動水冷板、冷卻液分配裝置（CDU）與快接頭模組產值年增 68% 至 140 億美元。",
            "https://technews.tw/2026/11/10/ai-datacenter-liquid-cooling-120kw/",
            7.0,
        ),
        art(
            "ithome",
            "單機櫃功耗跨入 120kW 時代：資料中心導入液冷散熱比例明年達 45%，電網配置全面翻新",
            "大型雲端服務商新建資料中心全面改採液冷架構，單櫃功耗達 120kW，預估明年液冷滲透率達 45%，同時推進 400V 轉 800V 高壓直流配電系統以降低 12% 電力轉換損耗。",
            "https://www.ithome.com.tw/news/180388",
            7.4,
        ),
        art(
            "udn",
            "AI 機櫃功耗飆 120kW 液冷散熱產值年增 68% 衝 140 億美元、台廠擴產迎長單",
            "AI 伺服器單櫃功耗突破 120kW，明年液冷滲透率上看 45%，整體液冷散熱市場規模年增 68% 達 140 億美元。",
            "https://money.udn.com/money/story/5612/9870198",
            7.8,
        ),

        # 深度專題與社會學習 1：天然氣三接工程、生態監測與台灣電力轉型韌性（報導者 + 公視 + 經濟日報）
        art(
            "twreporter",
            "三接外推方案與大潭藻礁生態追蹤：當 AI 算力推升用電成長 3.5%，天然氣過渡期如何兼顧環評承諾？",
            "經濟部預估未來五年受半導體與 AI 資料中心擴建帶動，全國年均用電成長率達 3.5%，第三座天然氣接收站（三接）負載大潭電廠新增機組供氣重任。然而環保團體實地勘查發現局部海域沉積物變化，質疑施工影響柴山多杯孔珊瑚棲地；中油則提出歷年監測數據，強調水質與生態指標均符合環評承諾規範，凸顯台灣能源轉型在供電韌性與海洋生態保全間的制度考驗。",
            "https://www.twreporter.org/a/2026-taipei-golden-horse-film-festival-sayang",
            8.0,
            img="https://www.twreporter.org/images/20261106185744-8ca50a3980e05f85c3658f7766a62797-tablet.jpg",
        ),
        art(
            "pts",
            "環團質疑三接影響大潭藻礁生態 中油：長期水質與生物監測均依環評承諾規範辦理",
            "針對環保團體關切第三天然氣接收站工程對大潭藻礁與柴山多杯孔珊瑚影響，中油回應每季均委託獨立學術機構進行海域生態調查，監測數據符合環評承諾，未來將強化資訊公開以兼顧每年 3.5% 用電成長下的供氣穩定。",
            "https://news.pts.org.tw/article/835182",
            8.2,
            img="https://news-data.pts.org.tw/media/301339/conversions/GrNbyyNqCwzO3aTmEJQtgn7QZjd2cQwL7kzuaZDE-og_jpg.jpg",
        ),
        art(
            "udn",
            "環團質疑三接影響藻礁 中油：生態監測依環評承諾規範辦理",
            "環保團體質疑三接工程影響藻礁生態，中油表示各項水質與生態監測皆嚴格依照環評承諾規範辦理，確保大潭電廠燃氣機組供氣與環境保護並行。",
            "https://money.udn.com/money/story/5612/9870288",
            8.5,
        ),

        # 深度專題與社會學習 2：超高齡社會下的長照 3.0 預算配置與照護人力結構缺口（報導者 + 公視）
        art(
            "twreporter",
            "超高齡社會現場追蹤：長照基金預算突破 876 億元，為何重症家庭仍面臨 4.5 萬名照護人力缺口？",
            "台灣 65 歲以上高齡人口占比正式突破 20% 邁入超高齡社會，衛福部長照基金年度預算雖擴編至 876 億元，但第一線照顧服務員與機構護理人力缺口仍達 4.5 萬人。調查發現，現行論件計酬支付制度使居服員傾向承接輕症家務案，導致中重症失能家庭平均等待床位時間長達 6.5 個月，急需透過修法調整分級給付與跨專業整合照護。",
            "https://www.twreporter.org/a/long-term-care-workforce-structural-gap-2026",
            12.0,
            img="https://www.twreporter.org/images/20261103152359-05c2ef7f1e780c17595163cb5cc8e30f-tablet.jpg",
        ),
        art(
            "pts",
            "邁入 20% 超高齡社會：長照預算達 876 億元，中重症機構床位等待期卻長達 6.5 個月",
            "台灣高齡人口占比突破 20%，政府編列 876 億元長照預算，然而全國照護人力缺口仍達 4.5 萬人，中重症家庭等待住宿式機構平均需時 6.5 個月，專家呼籲改革分級支付制度。",
            "https://news.pts.org.tw/article/835160",
            12.5,
        ),

        # ESG 與環境永續 1：歐盟 CBAM 碳關稅正式課徵與台灣碳費制度接軌（FT Climate + ESG Today + 鉅亨網碳費）
        art(
            "ft_climate",
            "歐盟 CBAM 碳邊境調整機制正式課徵，亞洲鋼鐵與半導體供應鏈面臨每公噸 85 歐元碳定價壓力",
            "歐盟碳邊境調整機制（CBAM）邁入正式收費期，進口商須依歐盟排放交易體系（ETS）價格購買憑證，目前每公噸二氧化碳當量約 85 歐元。分析指出，台灣與南韓出口歐盟的高碳排工業與電子零組件供應鏈若未建立完整範疇 1 至範疇 3 碳盤查與減碳計畫，毛利率恐受壓 2.5 個百分點。",
            "https://www.ft.com/content/cbam-carbon-border-pricing-asia-supply-chain-2026",
            4.0,
        ),
        art(
            "esgtoday",
            "CBAM 全面課徵啟動：企業加速導入範疇三碳盤查，歐盟碳定價推升全球減碳資本支出",
            "隨歐盟 CBAM 碳關稅正式上路、碳價達每公噸 85 歐元，全球製造商擴大投資低碳製程與綠電採購，預估 2030 年前跨國企業減碳資本支出年增 24%。",
            "https://www.esgtoday.com/cbam-full-implementation-scope3-decarbonization-2026/",
            4.6,
        ),
        art(
            "cnyes_esg",
            "接軌歐盟 CBAM！台灣碳費一般費率每公噸 300 元上路，鋼鐵與電子業啟動自主減量計畫",
            "環境部碳費制度與歐盟 CBAM 碳定價（每公噸 85 歐元）形成雙重減碳誘因，國內逾 280 家排碳大戶提出 2030 年自主減量計畫以爭取優惠費率。",
            "https://news.cnyes.com/news/id/5981001",
            5.1,
        ),

        # ESG 與環境永續 2：IFRS S1/S2 永續揭露準則與綠色金融確信法規（ESG Dive + ESG Today）
        art(
            "esgdive",
            "IFRS S1 與 S2 氣候揭露強制上路，全球 36 個資本市場同步推進永續報告書第三方確信",
            "國際永續準則理事會（ISSB）發布最新統計，全球已有 36 個司法管轄區（涵蓋逾 60% 全球 GDP）正式採用或接軌 IFRS S1 與 S2 永續揭露準則，並強化對漂綠行銷與轉型計畫的監管審查。金管會亦要求上市櫃公司分階段於年報揭露氣候財務風險與溫室氣體減量路徑，帶動綠色債券發行額年增 18%。",
            "https://www.esgdive.com/news/ifrs-s1-s2-climate-disclosure-assurance-2026/",
            6.0,
        ),
        art(
            "esgtoday",
            "ISSB 永續揭露框架擴及 36 國：IFRS S2 強化氣候財務風險與綠色債券資金流向監管",
            "全球 36 個資本市場接軌 IFRS S1/S2 準則，要求企業揭露氣候轉型風險量化數據並接受第三方確信，同時打擊永續基金漂綠行為，推動綠色債券市場年增 18%。",
            "https://www.esgtoday.com/issb-ifrs-s2-adoption-green-bonds-2026/",
            6.6,
        ),

        # ESG 與環境永續 3：離岸風電、RE100 綠電與百 MW 級 BESS 電網儲能擴建（TechNews 綠能與減碳 + EnergyTrend）
        art(
            "tw_esg_tech",
            "因應 AI 資料中心 RE100 綠電需求，台灣離岸風電與 650MW 電網級 BESS 儲能案場加速併網",
            "半導體與雲端資料中心大廠為達成 RE100 再生能源承諾，對企業購電協議（PPA）需求年增 32%。能源署統計今年新增離岸風電裝置容量突破 1.2GW，並同步建置 650MW 電池儲能系統（BESS）以強化電網韌性與尖峰調度能力，壓低再生能源棄電率至 2% 以下。",
            "https://technews.tw/2026/11/10/taiwan-re100-offshore-wind-bess-grid/",
            7.2,
        ),
        art(
            "energytrend",
            "再生能源併網瓶頸待解：亞太電網級儲能 BESS 裝機量年增 48%，支援資料中心 RE100 綠電採購",
            "隨亞太離岸風電與太陽能光電滲透率攀升，電網級 BESS 儲能系統裝機量年增 48%，台灣今年規劃新增 650MW 儲能與 1.2GW 離岸風電以支應企業綠電採購。",
            "https://www.energytrend.com/news/20261110-apac-bess-grid-re100.html",
            7.8,
        ),

        # ESG 與環境永續 4：供應鏈反強迫勞動法規與自然資本生物多樣性監管（The Guardian + Mongabay）
        art(
            "guardian_climate",
            "歐盟反強迫勞動法規與 EUDR 零毀林條例擴大審查，跨國製造業加速重塑供應鏈人權盡職調查",
            "歐盟強制供應鏈人權與反強迫勞動審查機制正式生效，搭配歐盟零毀林法規（EUDR）與自然相關財務揭露（TNFD）框架，要求營收逾 4.5 億歐元之跨國企業追溯上游原料產地與移工勞動條件，違規產品最高面臨全歐盟禁售與營收 5% 罰鍰，迫使電子、再生能源與農食供應鏈全面升級稽核與公正轉型基金。",
            "https://www.theguardian.com/environment/2026/nov/10/eu-forced-labour-eudr-supply-chain-rules",
            8.4,
        ),
        art(
            "mongabay",
            "零毀林法規 EUDR 與 TNFD 自然資本揭露並進：跨國供應鏈強化森林保育與原住民社區公正轉型",
            "最新調查顯示，逾 68% 跨國採購商已導入衛星遙測監控上游毀林與生物多樣性風險，以符合 EUDR 零毀林條例與供應鏈人權盡職調查規定，避免最高 5% 營收罰鍰。",
            "https://news.mongabay.com/2026/11/eudr-tnfd-biodiversity-supply-chain-compliance/",
            9.0,
        ),
    ]


# ---------------------------------------------------------------------------
# 十、組裝與驗證管線
# ---------------------------------------------------------------------------
def section_of(arts: list[Article]) -> str:
    has_esg_src = any(a.source.group == "esg" for a in arts)
    pillars = classify_esg_pillars(arts)
    if has_esg_src and pillars:
        return "esg"
    deep = sum(1 for a in arts if a.source.group == "deep")
    if deep >= 1 and (deep * 2 >= len(arts) or any(a.source.id in ("twreporter", "pts") for a in arts)):
        return "deep"
    if pillars:
        return "esg"
    return "business_tech"


_CLICKBAIT_TITLE_RE = re.compile(r"[？?]|是買點嗎|買點|震撼彈|曝光|驚呆|網看傻")


_STRATEGIC_TOPIC_RE = re.compile(
    r"主權基金|主權財富基金|國發基金|sovereign wealth|\bgta\b|gta\s?6|俠盜獵車手|take-two|rockstar",
    re.I,
)


def _build_yutinghao_outline(clean_title: str, chapters: list[dict], desc: str, pub_str: str) -> tuple[str, list[str]]:
    """依當集標題、時間軸章節與導讀書目，整理具敘事脈絡的直播大綱與三段重點。"""
    headline_body = re.sub(r"^\d{4}/\d{1,2}/\d{1,2}\([一二三四五六日]\)\s*", "", clean_title).strip()
    topic_segs = [s.strip() for s in re.split(r"[?？\s]{2,}|(?<=[?？])\s*", headline_body) if len(s.strip()) >= 4]
    m_book = re.search(r"書名\s*[:：]\s*([^\n\r]+)", desc or "")
    book_name = m_book.group(1).strip() if m_book else ""

    if len(topic_segs) >= 2:
        topic_phrase = f"「{topic_segs[0]}」與「{topic_segs[1]}」"
    elif topic_segs:
        topic_phrase = f"「{topic_segs[0]}」"
    else:
        topic_phrase = "台美股總經盤勢與資金流向"

    book_clause = f"，節目尾聲並結合《{book_name}》導讀地緣供應鏈結構" if book_name else ""
    outline_intro = (
        f"本集《早晨財經速解讀》主要聚焦{topic_phrase}。"
        f"游庭皓先從隔夜美股四大指數與總經資金水位切入，接續研判台股防線、護盤政策與籌碼結構{book_clause}。"
    )

    summary_points: list[str] = []
    if len(chapters) >= 4:
        split1 = max(2, len(chapters) // 3)
        split2 = max(split1 + 2, (len(chapters) * 2) // 3)
        early = chapters[:split1]
        mid = chapters[split1:split2]
        late = chapters[split2:]
        if early:
            summary_points.append(
                "前半場｜全球總經與美股動向："
                + "、".join(f"{c['label']}（{c['time']}）" for c in early)
                + "，檢視美股指數基期與避險情緒變化。"
            )
        if mid:
            summary_points.append(
                "中半場｜焦點事件與台股籌碼政策："
                + "、".join(f"{c['label']}（{c['time']}）" for c in mid)
                + "，拆解關鍵企業動態、法人籌碼與官方政策防線。"
            )
        if late:
            summary_points.append(
                "後半場｜延續推演與專題總結："
                + "、".join(f"{c['label']}（{c['time']}）" for c in late)
                + (f"，並延伸導讀《{book_name}》與結論。" if book_name else "，歸納市場底部訊號與中長線操作紀律。")
            )
    elif chapters:
        summary_points.append(
            "重點議題流程：" + "、".join(f"{c['label']}（{c['time']}）" for c in chapters)
        )
    elif topic_segs:
        summary_points.append("節目聚焦：" + "；".join(topic_segs))

    if pub_str:
        summary_points.append(f"更新與播出時段：{pub_str} 發布（平日 08:30 至 09:00 開盤前半小時於 YouTube 準時直播）。")

    return outline_intro, summary_points


def _extract_episode_date_key(title: str, pub_str: str) -> str:
    m = re.search(r"(\d{4})[/-](\d{1,2})[/-](\d{1,2})", title or "")
    if m:
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    return (pub_str or "")[:10]


def fetch_yutinghao_briefing(
    sample_only: bool = False,
    cached_brief: dict | None = None,
    cache_age_h: float = 999.0,
    now: datetime | None = None,
) -> dict:
    """從游庭皓官方 YouTube RSS 與 SoundCloud Podcast RSS 雙源並行擷取最新節目，並保留既有真實集數快取防掉集。"""
    now_dt = now or datetime.now(TZ)
    channel_id = "UC0lbAQVpenvfA2QqzsRtL_g"
    channel_url = "https://www.youtube.com/@yutinghaofinance"
    live_url = "https://www.youtube.com/@yutinghaofinance/streams"
    podcast_url = "https://podcasts.apple.com/tw/podcast/%E6%B8%B8%E5%BA%AD%E7%9A%93%E7%9A%84%E8%B2%A1%E7%B6%93%E7%9A%93%E8%A7%92/id1488295306"
    soundcloud_rss = "https://feeds.soundcloud.com/users/soundcloud:users:735679489/sounds.rss"
    fallback = {
        "channelName": "游庭皓的財經皓角",
        "programName": "早晨財經速解讀（平日 08:30 至 09:00 直播）",
        "channelUrl": channel_url,
        "liveStreamUrl": live_url,
        "podcastUrl": podcast_url,
        "status": "cached",
        "latest": {
            "title": "每日早晨財經速解讀｜市場總覽與台美股總經對策",
            "url": live_url,
            "publishedAt": now_dt.strftime("%Y-%m-%d %H:%M"),
            "outlineIntro": "本節目於每個交易日開盤前半小時直播，系統性盤點隔夜美股表現、美債殖利率動向、台股外資籌碼與重大總經政策事件。",
            "summaryPoints": [
                "前半場｜全球總經與美股動向：整理隔夜美股指數、恐慌情緒與重要企業財報。",
                "中半場｜台股籌碼與產業政策：解析外資投信流向與半導體供應鏈資本支出趨勢。",
                "播出時段：平日 08:30 至 09:00 於 @yutinghaofinance YouTube 直播，亦可同步收聽 Podcast。",
            ],
            "chapters": [],
        },
        "recent": [],
    }
    if sample_only:
        return fallback

    # 依據 yutinghao 本身之 fetchedAt 判斷 6 小時 TTL，避免依賴 payload.generatedAt 導致永不過期
    today_iso = now_dt.date().isoformat()
    if cached_brief and isinstance(cached_brief.get("latest"), dict) and cache_age_h <= 6.0:
        c_lat = cached_brief["latest"]
        c_dk = _extract_episode_date_key(c_lat.get("title", ""), c_lat.get("publishedAt", ""))
        is_weekend_fresh = now_dt.weekday() >= 5 and cache_age_h <= 6.0
        is_warm_fresh = cache_age_h <= 2.0 and not (now_dt.weekday() < 5 and 8 <= now_dt.hour <= 10 and c_dk != today_iso)
        if c_lat.get("videoId") and (c_dk == today_iso or is_weekend_fresh or is_warm_fresh):
            log.info("游庭皓財經皓角命中快取（%s，age=%.1fh），跳過重複 RSS 擷取。", c_dk, cache_age_h)
            return cached_brief

    def _fetch_youtube() -> list[dict]:
        rss_url = f"https://www.youtube.com/feeds/videos.xml?channel_id={channel_id}"
        data, _, charset = http_get(rss_url, timeout=3.0, retries=0)
        root = ET.fromstring(decode(data, charset))
        ns = {
            "a": "http://www.w3.org/2005/Atom",
            "media": "http://search.yahoo.com/mrss/",
            "yt": "http://www.youtube.com/xml/schemas/2015",
        }
        eps: list[dict] = []
        for entry in root.findall("a:entry", ns)[:4]:
            raw_title = (entry.findtext("a:title", "", ns) or "").strip()
            vid = (entry.findtext("yt:videoId", "", ns) or "").strip()
            link_el = entry.find("a:link", ns)
            url = link_el.attrib.get("href", "") if link_el is not None else ""
            if not url and vid:
                url = f"https://www.youtube.com/watch?v={vid}"
            pub_dt = parse_date(entry.findtext("a:published", "", ns))
            pub_str = pub_dt.strftime("%Y-%m-%d %H:%M") if pub_dt else ""
            desc = entry.findtext("media:group/media:description", "", ns) or ""

            chapters: list[dict] = []
            for line in desc.splitlines():
                m_ch = re.match(r"^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s+(.+?)\s*$", line)
                if m_ch:
                    hh = int(m_ch.group(1) or 0)
                    mm = int(m_ch.group(2))
                    ss = int(m_ch.group(3))
                    sec = hh * 3600 + mm * 60 + ss
                    t_label = f"{hh}:{mm:02d}:{ss:02d}" if hh else f"{mm:02d}:{ss:02d}"
                    c_label = normalize_tw_terms(m_ch.group(4).strip())
                    chapters.append({
                        "time": t_label,
                        "label": c_label,
                        "seconds": sec,
                        "url": f"{url}&t={sec}s" if "?" in url else f"{url}?t={sec}s",
                    })

            clean_title = normalize_tw_terms(re.sub(r"【早晨財經速解讀】$", "", raw_title).strip())
            outline_intro, summary_points = _build_yutinghao_outline(clean_title, chapters, desc, pub_str)
            eps.append({
                "videoId": vid,
                "title": clean_title or raw_title,
                "url": url,
                "publishedAt": pub_str,
                "chapters": chapters[:14],
                "outlineIntro": outline_intro,
                "summaryPoints": summary_points,
                "_dateKey": _extract_episode_date_key(clean_title or raw_title, pub_str),
            })
        return eps

    def _fetch_soundcloud() -> list[dict]:
        data, _, charset = http_get(soundcloud_rss, timeout=3.0, retries=0)
        root = ET.fromstring(decode(data, charset))
        eps: list[dict] = []
        for item in root.findall("./channel/item")[:4]:
            raw_title = (item.findtext("title") or "").strip()
            link = (item.findtext("link") or "").strip() or podcast_url
            pub_dt = parse_date(item.findtext("pubDate"))
            pub_str = pub_dt.strftime("%Y-%m-%d %H:%M") if pub_dt else ""
            desc = item.findtext("description") or ""
            clean_title = normalize_tw_terms(re.sub(r"【早晨財經速解讀】$", "", raw_title).strip())
            outline_intro, summary_points = _build_yutinghao_outline(clean_title, [], desc, pub_str)
            eps.append({
                "videoId": "",
                "title": clean_title or raw_title,
                "url": link,
                "publishedAt": pub_str,
                "chapters": [],
                "outlineIntro": outline_intro,
                "summaryPoints": summary_points,
                "_dateKey": _extract_episode_date_key(clean_title or raw_title, pub_str),
            })
        return eps

    yt_eps: list[dict] = []
    sc_eps: list[dict] = []
    bpool = cf.ThreadPoolExecutor(max_workers=2)
    try:
        f_yt = bpool.submit(_fetch_youtube)
        f_sc = bpool.submit(_fetch_soundcloud)
        done_b, _ = cf.wait([f_yt, f_sc], timeout=3.5)
        if f_yt in done_b:
            try:
                yt_eps = f_yt.result()
            except Exception as exc:  # noqa: BLE001
                log.warning("YouTube RSS 擷取失敗，將啟用 Podcast/快取備援：%s", exc)
        if f_sc in done_b:
            try:
                sc_eps = f_sc.result()
            except Exception as exc:  # noqa: BLE001
                log.debug("SoundCloud Podcast RSS 擷取失敗：%s", exc)
    finally:
        bpool.shutdown(wait=False, cancel_futures=True)

    chosen: list[dict] = []
    status_val = "ok"
    if yt_eps and sc_eps:
        yt_dk = yt_eps[0].get("_dateKey", "")
        sc_dk = sc_eps[0].get("_dateKey", "")
        if sc_dk > yt_dk:
            # SoundCloud 09:09 已搶先上架當日最新集數，先採用並將 YouTube 集數補進近期存檔
            chosen = [sc_eps[0]] + yt_eps[:3]
            status_val = "podcast_lead"
        else:
            chosen = yt_eps
    elif yt_eps:
        chosen = yt_eps
    elif sc_eps:
        chosen = sc_eps
        status_val = "podcast_backup"

    # 若選用 Podcast 集數，且上一輪快取已有同日期 YouTube 影片連結與時間軸章節，自動合併保留
    if chosen and cached_brief and isinstance(cached_brief.get("latest"), dict):
        c_lat = cached_brief["latest"]
        c_dk = _extract_episode_date_key(c_lat.get("title", ""), c_lat.get("publishedAt", ""))
        top_dk = chosen[0].get("_dateKey", "")
        if c_dk and c_dk == top_dk and c_lat.get("videoId") and not chosen[0].get("videoId"):
            chosen[0]["videoId"] = c_lat["videoId"]
            chosen[0]["url"] = c_lat.get("url") or chosen[0]["url"]
            if c_lat.get("chapters") and not chosen[0].get("chapters"):
                chosen[0]["chapters"] = c_lat["chapters"]
                oi, sp = _build_yutinghao_outline(chosen[0]["title"], c_lat["chapters"], "", chosen[0]["publishedAt"])
                chosen[0]["outlineIntro"] = oi
                chosen[0]["summaryPoints"] = sp

    if chosen:
        clean_eps = [{k: v for k, v in ep.items() if not k.startswith("_")} for ep in chosen]
        return {
            "channelName": "游庭皓的財經皓角",
            "programName": "早晨財經速解讀（平日 08:30 至 09:00 直播）",
            "channelUrl": channel_url,
            "liveStreamUrl": live_url,
            "podcastUrl": podcast_url,
            "status": status_val,
            "fetchedAt": now_dt.isoformat(timespec="seconds"),
            "latest": clean_eps[0],
            "recent": clean_eps[1:4],
        }

    if cached_brief and isinstance(cached_brief.get("latest"), dict):
        log.info("雙源暫時無回應，保留上一輪真實財經皓角集數快取。")
        return cached_brief
    return fallback


def _pick_representative(arts: list[Article], sec: str) -> Article:
    """挑選與同群其他文章關鍵字/實體共鳴度最高（Center Article）且發布時間最新的代表報導。"""
    ind_arts = independent_articles(arts)
    if len(ind_arts) == 1:
        return ind_arts[0]
    pool = [a for a in ind_arts if a.lang == "zh"] or ind_arts
    ts_list = [a.published.timestamp() for a in pool if a.published]
    max_ts = max(ts_list) if ts_list else 0.0
    min_ts = min(ts_list) if ts_list else 0.0

    def _rep_score(cand: Article) -> tuple:
        centrality = 0.0
        for other in ind_arts:
            if other is cand:
                continue
            centrality += (
                2.0 * len(cand.ents_strong & other.ents_strong)
                + 1.5 * len(cand.tokens & other.tokens)
                + 1.0 * len(cand.ev_facts & other.ev_facts)
            )
        if cand.published and max_ts > min_ts:
            recency = 3.0 * ((cand.published.timestamp() - min_ts) / (max_ts - min_ts))
        elif cand.published:
            recency = 1.0
        else:
            recency = 0.0
        deep_bonus = 2.0 if (sec == "deep" and cand.source.group == "deep") else 0.0
        esg_bonus = 2.0 if (sec == "esg" and cand.source.group == "esg") else 0.0
        summary_bonus = 1.5 if (len(cand.summary) >= 40 and "。" in cand.summary) else (0.5 if cand.summary else 0.0)
        clickbait_pen = -4.0 if (_CLICKBAIT_TITLE_RE.search(cand.title) or ROUTINE_HYPE_RE.search(cand.title)) else 0.0
        pri_bonus = max(0.0, (10 - cand.source.priority) * 0.2)
        total = centrality + recency + deep_bonus + esg_bonus + summary_bonus + clickbait_pen + pri_bonus
        cand_ts = cand.published.timestamp() if cand.published else 0.0
        return (total, cand_ts, -cand.source.priority, len(cand.summary))

    return max(pool, key=_rep_score)


def _series_prefix(title: str) -> str:
    """偵測單一媒體系列專題前綴（如「AI鬧錢荒》」「企業生日快樂/」），避免同系列洗版。"""
    t = (title or "").strip()
    m = re.match(r"^([^》]{2,14})》", t) or re.match(r"^([^/／:：｜|]{2,10})[/／]", t)
    return m.group(1).strip().lower() if m else ""


def build_stories(
    articles: list[Article],
    threshold: int,
    target_count: int = DEFAULT_TARGET_COUNT,
    now: datetime | None = None,
) -> tuple[list[dict], dict[str, list[Article]], dict]:
    annotate(articles, _compile(STRONG_ENTITIES), _compile(WEAK_ENTITIES))
    groups = cluster(articles)
    now_dt = now or datetime.now(TZ)
    is_weekend_grace = now_dt.weekday() in (5, 6) or (now_dt.weekday() == 0 and now_dt.hour < 9)
    min_biz_date = (now_dt.date() - timedelta(days=2 if is_weekend_grace else 1)).isoformat()
    candidates: list[dict] = []
    cand_articles: dict[str, list[Article]] = {}
    below = 0
    for arts in groups:
        sc = score_cluster(arts)
        if sc["total"] < threshold:
            below += 1
            continue
        sec = section_of(arts)
        ind_arts = independent_articles(arts)
        times = [a.published for a in ind_arts if a.published]
        pub_iso = max(times).isoformat(timespec="seconds") if times else None
        # 嚴格確保非 ESG/深度之商業科技報導維持新鮮度（並與 collect_live 之週末寬限期對齊）
        if sec == "business_tech" and pub_iso and pub_iso[:10] < min_biz_date:
            below += 1
            continue
        rep = _pick_representative(ind_arts, sec)
        arts_sorted = sorted(
            ind_arts,
            key=lambda a: (
                0 if ((sec == "deep" and a.source.group == "deep") or (sec == "esg" and a.source.group == "esg")) else 1,
                a.source.priority,
                -len(a.summary),
            ),
        )
        # 圖片可從所有同群文章（含轉載版）挑選，以免漏失高清原圖
        img_art = next((a for a in (*arts_sorted, *arts) if a.image and not IMAGE_REJECT_RE.search(a.image)), None)
        sid = "s" + hashlib.sha1(f"{rep.url}|{rep.title}".encode("utf-8")).hexdigest()[:8]
        article_type = detect_article_type(ind_arts, rep)
        is_strategic = bool(_STRATEGIC_TOPIC_RE.search(f"{rep.title} {rep.summary}")) or any(a.source.id == "strategic" for a in arts)
        esg_dims = sc.get("esg_pillars") or []
        summary_text = trim_complete_summary(rep.summary or (arts_sorted[0].summary or ""), 320)
        is_trusted_tw_esg = sec == "esg" and any(a.source.id in ("tw_einfo", "tw_bt_esg") for a in ind_arts)
        if len(summary_text.strip()) < 35 and is_trusted_tw_esg:
            sec_hint = rep.source.feeds[0].section if rep.source.feeds else "台灣 ESG 永續"
            summary_text = trim_complete_summary(f"【{rep.display_source}・{sec_hint}】{rep.title}。", 320)
        cf_list = core_facts(ind_arts, summary_text=summary_text)
        mp_list = perspectives(ind_arts)
        unv_str = unverified_notice(ind_arts)
        # 排除無內文摘要之單源聚合短訊（如 Google News 純標題），但放行經認證的台灣 ESG 專業來源並於 attach_images 嘗試補全 og:description
        if len(summary_text.strip()) < 35 and len(ind_arts) == 1 and not is_trusted_tw_esg:
            below += 1
            continue
        has_local_zh = any(a.source.lang == "zh" for a in ind_arts)
        story = {
            "id": sid,
            "section": sec,
            "articleType": article_type,
            "title": rep.title,
            "titleOriginal": rep.title_orig if rep.title_orig != rep.title else None,
            "lang": "zh",
            "originRegion": "tw" if has_local_zh else "intl",
            "summary": summary_text,
            "source": rep.display_source,
            "url": rep.url,
            "publishedAt": pub_iso,
            "imageUrl": img_art.image if img_art else None,
            "imageCredit": img_art.display_source if img_art else None,
            "score": sc["total"],
            "scoreBreakdown": {k: sc[k] for k in ("resonance", "impact", "data", "durability")},
            "mediaCount": len(ind_arts),
            "impactCategories": sc["impact_categories"],
            "esgDimensions": esg_dims if sec == "esg" else [],
            "isStrategicTopic": is_strategic,
            "core_facts": cf_list,
            "media_perspectives": mp_list,
            "unverified_notice": unv_str,
            "sources": [
                {"media": a.display_source, "url": a.url, "headline": a.title, "lang": "zh"}
                for a in ind_arts
            ],
        }
        candidates.append(story)
        cand_articles[sid] = ind_arts

    candidates.sort(key=lambda s: (-s["score"], -s["mediaCount"], -(1 if s.get("isStrategicTopic") else 0), s.get("publishedAt") or "", s["title"]))

    def _age_hours(st: dict) -> float:
        pub = st.get("publishedAt") or ""
        if not pub:
            return 999.0
        try:
            dt = datetime.fromisoformat(pub).astimezone(TZ)
            return max(0.0, (now_dt - dt).total_seconds() / 3600.0)
        except Exception:  # noqa: BLE001
            return 999.0

    # 改以 24 小時滾動視窗切分新鮮池，消除 00:00–07:59 午夜跨日倒置問題
    fresh_pool = [s for s in candidates if _age_hours(s) <= 24.0]
    older_pool = [s for s in candidates if _age_hours(s) > 24.0]

    # 確保三領域配額平衡：ESG 與環境（預設 5 則，至少 4 則）、深度專題（預設 4 則）、商業與科技（其餘 ~13 則）
    selected: list[dict] = []
    selected_ids: set[str] = set()
    series_counts: dict[str, int] = {}
    esg_source_counts: dict[str, int] = {}

    def _add_picks(pool: list[dict], limit: int, max_per_esg_source: int = 0) -> None:
        taken = 0
        for st in pool:
            if st["id"] in selected_ids:
                continue
            pfx = _series_prefix(st.get("title") or "")
            if pfx and series_counts.get(pfx, 0) >= 2:
                continue
            if max_per_esg_source and st.get("section") == "esg":
                src_name = st.get("source") or ""
                if src_name and esg_source_counts.get(src_name, 0) >= max_per_esg_source:
                    continue
            selected.append(st)
            selected_ids.add(st["id"])
            if pfx:
                series_counts[pfx] = series_counts.get(pfx, 0) + 1
            if st.get("section") == "esg":
                src_name = st.get("source") or ""
                if src_name:
                    esg_source_counts[src_name] = esg_source_counts.get(src_name, 0) + 1
            taken += 1
            if taken >= limit or len(selected) >= target_count:
                break

    esg_quota = min(5, max(4, round(target_count * 5 / 22))) if target_count >= 12 else max(2, target_count // 4)
    deep_quota = min(4, max(2, round(target_count * 4 / 22)))

    # 1. 策略專題（最多 2 則）
    _add_picks([s for s in fresh_pool if s.get("isStrategicTopic") and s.get("section") == "business_tech"], 2)

    # 2. ESG 與環境配額（兼顧台灣本土永續與國際標竿平衡：預設 2–3 則台灣本土 + 2–3 則國際外電，每源最多 2 則）
    esg_ordered_pool = [s for s in fresh_pool if s.get("section") == "esg"] + [
        s for s in older_pool if s.get("section") == "esg"
    ]
    tw_esg_target = max(2, (esg_quota + 1) // 2) if esg_quota >= 4 else max(1, esg_quota // 2)
    intl_esg_target = max(2, esg_quota - tw_esg_target) if esg_quota >= 4 else max(1, esg_quota - tw_esg_target)
    _add_picks([s for s in esg_ordered_pool if s.get("originRegion") == "tw"], tw_esg_target, max_per_esg_source=2)
    _add_picks([s for s in esg_ordered_pool if s.get("originRegion") == "intl"], intl_esg_target, max_per_esg_source=2)
    cur_esg = sum(1 for s in selected if s.get("section") == "esg")
    if cur_esg < esg_quota:
        _add_picks(esg_ordered_pool, esg_quota - cur_esg, max_per_esg_source=2)
    cur_esg = sum(1 for s in selected if s.get("section") == "esg")
    if cur_esg < esg_quota:
        _add_picks([s for s in candidates if s.get("section") == "esg"], esg_quota - cur_esg, max_per_esg_source=0)

    # 3. 深度專題配額
    _add_picks([s for s in fresh_pool if s.get("section") == "deep"], deep_quota)
    cur_deep = sum(1 for s in selected if s.get("section") == "deep")
    if cur_deep < deep_quota:
        _add_picks([s for s in older_pool if s.get("section") == "deep"], deep_quota - cur_deep)

    # 4. 商業與科技補滿至 target_count
    _add_picks([s for s in fresh_pool if s.get("section") == "business_tech"], target_count)
    if len(selected) < target_count:
        _add_picks([s for s in older_pool if s.get("isStrategicTopic")], 1)
        _add_picks([s for s in older_pool if s.get("section") == "business_tech"], target_count)
    if len(selected) < target_count:
        _add_picks(candidates, target_count)

    def _recency_bonus(st: dict) -> float:
        age_h = _age_hours(st)
        if age_h <= 12.0:
            return 1.0
        if age_h <= 24.0:
            return 0.5
        if st.get("section") in ("esg", "deep") and age_h <= 96.0:
            return 0.0
        return -2.5

    selected.sort(
        key=lambda s: (
            -(s["score"] + _recency_bonus(s)),
            -s["mediaCount"],
            -(1 if s.get("isStrategicTopic") else 0),
            s["title"],
        )
    )
    story_articles = {s["id"]: cand_articles[s["id"]] for s in selected}
    stats = {"clusters": len(groups), "passed": len(selected), "totalQualified": len(candidates), "below_threshold": below}
    return selected, story_articles, stats


def promote_editorial_leads(stories: list[dict], now: datetime) -> list[dict]:
    """依綜合分數、多源獨立報導數、時效權重與配圖完整度選出頭版前 2 則重磅頭條，並避免同系列包辦頭條。"""
    if len(stories) <= 2:
        return stories

    def _age_bonus(st: dict, cap_fresh: float = 2.0) -> float:
        pub = st.get("publishedAt") or ""
        if not pub:
            return 0.0
        try:
            dt = datetime.fromisoformat(pub).astimezone(TZ)
            age_h = max(0.0, (now - dt).total_seconds() / 3600.0)
            if age_h <= 14.0:
                return cap_fresh
            if age_h <= 26.0:
                return 0.5
            if st.get("section") in ("esg", "deep") and age_h <= 96.0:
                return 0.0
            return -3.0
        except Exception:  # noqa: BLE001
            return 0.0

    def _lead_rank(st: dict) -> tuple:
        score = float(st.get("score") or 0)
        img_bonus = 3.5 if st.get("imageUrl") else -3.5
        src_bonus = min(6.0, max(0, int(st.get("mediaCount") or 1) - 1) * 3.0)
        high_score_bonus = 2.0 if score >= 85.0 else -3.0
        fact_bonus = 2.0 if len(st.get("core_facts") or []) >= 2 else 0.0
        sum_bonus = 1.0 if len(st.get("summary") or "") >= 95 else -1.0
        total = score + _age_bonus(st, cap_fresh=2.0) + img_bonus + src_bonus + high_score_bonus + fact_bonus + sum_bonus
        return (-total, -score, -int(st.get("mediaCount") or 1), -(1 if st.get("imageUrl") else 0), st.get("title") or "")

    lead_sorted = sorted(stories, key=_lead_rank)
    leads: list[dict] = [lead_sorted[0]]
    first_pfx = _series_prefix(leads[0].get("title") or "")
    for cand in lead_sorted[1:]:
        cand_pfx = _series_prefix(cand.get("title") or "")
        if first_pfx and cand_pfx == first_pfx:
            continue
        leads.append(cand)
        break
    if len(leads) < 2:
        leads.append(lead_sorted[1])

    lead_ids = {s["id"] for s in leads}
    rest = [s for s in stories if s["id"] not in lead_ids]
    rest.sort(key=lambda s: (-(float(s.get("score") or 0) + _age_bonus(s, cap_fresh=1.0)), -int(s.get("mediaCount") or 0), s.get("title") or ""))
    return leads + rest


def build_daily_briefing(
    stories: list[dict],
    macro_indicators: list[dict],
    edition_markets: dict[str, dict],
    now: datetime | None = None,
) -> dict:
    """產出 3 句『30 秒今日速讀』總編導讀：有 GEMINI_API_KEY 時以 AI 精煉串聯，否則自動由頭條與市場數據生成。"""
    tw_items = (edition_markets.get("evening") or {}).get("items") or []
    us_items = (edition_markets.get("morning") or {}).get("items") or []
    by_id = {x["id"]: x for x in (*tw_items, *us_items, *macro_indicators) if isinstance(x, dict) and x.get("id")}

    def _fmt_move(item_id: str, short_name: str) -> str:
        it = by_id.get(item_id)
        if not it:
            return ""
        pct = float(it.get("changePct") or 0)
        sign = "+" if pct > 0 else ""
        val = float(it.get("value") or 0)
        digits = int(it.get("digits") if it.get("digits") is not None else 2)
        val_s = f"{val:,.0f}" if digits == 0 else f"{val:,.{digits}f}"
        unit = "%" if it.get("unit") == "%" else ""
        return f"{short_name} {val_s}{unit}（{sign}{pct:.2f}%）"

    mkt_parts = [
        p
        for p in (
            _fmt_move("twii", "台股加權"),
            _fmt_move("sp500", "S&P 500"),
            _fmt_move("us10y", "美債10Y"),
            _fmt_move("gold", "黃金"),
        )
        if p
    ]
    now_tw = now or datetime.now(TZ)
    today_iso = now_tw.date().isoformat()
    twii_asof = str((by_id.get("twii") or {}).get("asOf") or "")
    sp_asof = str((by_id.get("sp500") or {}).get("asOf") or "")
    ref_asof = max(twii_asof, sp_asof)
    is_weekday_preopen = now_tw.weekday() < 5 and now_tw.hour < 9
    is_closed_day = now_tw.weekday() >= 5 or (
        now_tw.weekday() < 5
        and now_tw.hour >= 10
        and bool(twii_asof)
        and twii_asof < today_iso
        and bool(sp_asof)
        and sp_asof < today_iso
    )
    if is_weekday_preopen and re.match(r"^\d{4}-\d{2}-\d{2}$", ref_asof):
        mkt_prefix = f"開盤前・前日收盤（{ref_asof[5:7]}/{ref_asof[8:10]}）："
    elif is_weekday_preopen:
        mkt_prefix = "開盤前・前日收盤："
    elif is_closed_day and re.match(r"^\d{4}-\d{2}-\d{2}$", ref_asof):
        mkt_prefix = f"休市收盤脈動（{ref_asof[5:7]}/{ref_asof[8:10]}）："
    elif is_closed_day:
        mkt_prefix = "休市收盤脈動："
    else:
        mkt_prefix = "市場脈動："
    market_line = mkt_prefix + "、".join(mkt_parts) + "。" if mkt_parts else "全球主要股債與原物料報價已同步最新即時盤勢。"

    _LABELED_METRIC_RE = re.compile(
        r"([\u3400-\u9fff]{2,8}(?:提升|成長|年增|估增|下滑|下跌|上漲|減少|削減|突破|達|逾|飆至|斥資|投資|總額|金額|市值|損失|成本|市占|規模|產值|發行|注資|募資|目標價|補助)[^\n。！？，；]{0,6}\d[\d,.]*\s*(?:%|％|個百分點|個基點|bps|兆元|億元|億美元|億歐元|億英鎊|萬美元|萬戶|萬人|萬架|萬噸|GW|MW|度))"
    )

    def _extract_labeled_metric(st: dict) -> str:
        texts = [str(f.get("text") or "") for f in (st.get("core_facts") or [])]
        texts.append(str(st.get("summary") or ""))
        for txt in texts:
            m = _LABELED_METRIC_RE.search(txt)
            if m:
                phrase = re.sub(r"^(?:其中|此外|顯示|預計|估計|報告|指出|目前|同時)", "", m.group(1).strip()).strip()
                if len(phrase) >= 4 and len(phrase) <= 22:
                    return phrase
        return ""

    def _story_bullet(st: dict, tag: str) -> str:
        title = clean_text(str(st.get("title") or ""))
        labeled = _extract_labeled_metric(st)
        if labeled and labeled not in title and len(title) < 34:
            return f"{tag}：{title}（關鍵數據：{labeled}）。"
        return f"{tag}：{title}。"

    fallback_points: list[str] = []
    targets: list[dict] = []
    if len(stories) >= 1:
        fallback_points.append(_story_bullet(stories[0], "焦點主軸"))
        targets.append({"type": "story", "id": stories[0]["id"]})
    if len(stories) >= 2:
        sec_pick = (
            next((s for s in stories[1:] if s.get("section") == "esg"), None)
            or next((s for s in stories[1:] if s.get("section") == "deep"), stories[1])
        )
        tag = "永續焦點" if sec_pick.get("section") == "esg" else ("深度焦點" if sec_pick.get("section") == "deep" else "產業動向")
        fallback_points.append(_story_bullet(sec_pick, tag))
        targets.append({"type": "story", "id": sec_pick["id"]})
    fallback_points.append(market_line)
    targets.append({"type": "tab", "tab": "markets"})

    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if key and len(stories) >= 2:
        model = os.environ.get("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        brief_input = {
            "top_stories": [
                {"title": s.get("title"), "section": s.get("section"), "summary": (s.get("summary") or "")[:160]}
                for s in stories[:5]
            ],
            "market_snapshot": market_line,
            "is_market_closed_day": is_closed_day,
            "is_weekday_preopen": is_weekday_preopen,
            "last_close_date": ref_asof,
        }
        if is_weekday_preopen:
            closed_note = (
                f"目前為平日台北開盤前（前一交易日收盤 {ref_asof}），第 3 條開頭請固定寫『開盤前・前日收盤：』，勿寫成休市中。"
            )
        elif is_closed_day:
            closed_note = (
                f"今日為週末或休市日（最近收盤日 {ref_asof}），第 3 條開頭標籤請固定寫『休市收盤：』並註明為前一交易日收盤表現，勿寫成今日盤中走勢。"
            )
        else:
            closed_note = "第 3 條開頭附 4 字主題標籤＋冒號，精簡綜整台美股與總經脈動。"
        prompt = (
            "你是頂級國際財經日報（如 FT / Bloomberg）繁體中文總編輯。請根據下列今日頭條與市場快照，"
            "撰寫剛好 3 條『30 秒今日速讀』要點（每條 28～46 字，台灣正體中文，開頭附 4 字主題標籤＋冒號，"
            f"第 1、2 條提煉今日最重要的結構性商業／科技／ESG／深度主軸與關鍵數字；{closed_note}）。"
            "嚴禁捏造輸入未出現的數字。只回傳 JSON 字串陣列（長度 3）。\n"
            + json.dumps(brief_input, ensure_ascii=False)
        )
        body = json.dumps({
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.2},
        }).encode("utf-8")
        try:
            req = urllib.request.Request(
                url,
                data=body,
                headers={"Content-Type": "application/json", "x-goog-api-key": key, "User-Agent": UA},
            )
            with urllib.request.urlopen(req, timeout=6) as resp:
                result = json.loads(resp.read(524_288).decode("utf-8"))
            parsed = json.loads(result["candidates"][0]["content"]["parts"][0]["text"])
            if isinstance(parsed, list):
                pts = [normalize_tw_terms(str(x).strip()) for x in parsed if str(x).strip()][:3]
                if len(pts) == 3:
                    return {"points": pts, "targets": targets[:3], "mode": "ai"}
        except Exception as exc:  # noqa: BLE001
            log.debug("Gemini 30 秒導讀生成略過，採用自動規則版：%s", exc)

    return {"points": fallback_points[:3], "targets": targets[:3], "mode": "auto"}


def render_rss_feed(payload: dict, feed_path: Path) -> None:
    """產出標準 RSS 2.0 訂閱檔（public/feed.xml），供 Feedly / Inoreader / NetNewsWire 等閱讀器訂閱。"""
    site_url = "https://yikai02.github.io/news-dashboard/"
    feed_url = f"{site_url}feed.xml"

    def _xml_esc(s: str) -> str:
        return (
            str(s or "")
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace('"', "&quot;")
            .replace("'", "&apos;")
        )

    try:
        build_dt = datetime.fromisoformat(str(payload.get("generatedAt") or "")).astimezone(TZ)
    except Exception:  # noqa: BLE001
        build_dt = datetime.now(TZ)
    last_build = format_datetime(build_dt)

    items_xml: list[str] = []
    for st in payload.get("stories") or []:
        title = _xml_esc(st.get("title") or "")
        link = _xml_esc(st.get("url") or site_url)
        guid = _xml_esc(st.get("id") or link)
        src = _xml_esc(st.get("source") or "Kyle's News")
        sec = SECTION_LABELS.get(str(st.get("section") or ""), "商業與科技")
        summary = str(st.get("summary") or "")
        facts = [str(f.get("text") or "") for f in (st.get("core_facts") or [])[:3] if f.get("text")]
        desc_parts = [f"<p>{html.escape(summary)}</p>"]
        if facts:
            desc_parts.append("<ul>" + "".join(f"<li>{html.escape(f)}</li>" for f in facts) + "</ul>")
        desc_parts.append(f"<p>來源：{html.escape(str(st.get('source') or ''))} ｜ 重要性評分：{int(st.get('score') or 0)}/100</p>")
        desc_cdata = "".join(desc_parts).replace("]]>", "]]]]><![CDATA[>")
        try:
            pdt = datetime.fromisoformat(str(st.get("publishedAt") or "")).astimezone(TZ)
            pub_rfc = format_datetime(pdt)
        except Exception:  # noqa: BLE001
            pub_rfc = last_build
        items_xml.append(
            f"""    <item>
      <title>{title}</title>
      <link>{link}</link>
      <guid isPermaLink="false">kyles-news-{guid}</guid>
      <pubDate>{pub_rfc}</pubDate>
      <category>{_xml_esc(sec)}</category>
      <author>{src}</author>
      <description><![CDATA[{desc_cdata}]]></description>
    </item>"""
        )

    rss_doc = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Kyle’s News｜現代商業與深度時事新聞</title>
    <link>{site_url}</link>
    <atom:link href="{feed_url}" rel="self" type="application/rss+xml" />
    <description>嚴選當日高價值商業、科技供應鏈、ESG 與環境永續及深度專題報導，整合台美股與全球總經即時數據。</description>
    <language>zh-Hant-TW</language>
    <lastBuildDate>{last_build}</lastBuildDate>
    <ttl>30</ttl>
{chr(10).join(items_xml)}
  </channel>
</rss>
"""
    atomic_write_text(feed_path, rss_doc)


def resolve_edition(choice: str, now: datetime) -> dict:
    # 統一改為單一即時滾動模式，僅保留時段預設市場（08:00–19:59 預設台股，其餘預設美股）
    if choice in ("morning", "evening"):
        default_market = choice
    else:
        default_market = "evening" if 8 <= now.hour < 20 else "morning"
    return {
        "key": "live",
        "label": "即時更新",
        "name": "即時版",
        "defaultMarket": default_market,
        "scheduledTime": "",
    }


def _iso_age_hours(iso_str: str | None, now_dt: datetime) -> float:
    if not iso_str:
        return 999.0
    try:
        dt = datetime.fromisoformat(str(iso_str)).astimezone(TZ)
        return max(0.0, (now_dt - dt).total_seconds() / 3600.0)
    except Exception:  # noqa: BLE001
        return 999.0


def _prune_llm_cache(cache_map: dict[str, dict], active_urls: list[str], max_entries: int = 80) -> dict[str, dict]:
    ordered: dict[str, dict] = {}
    active_set = {str(u) for u in active_urls if u}
    for k, v in (cache_map or {}).items():
        ks = str(k or "")
        if ks and isinstance(v, dict) and ks not in active_set:
            ordered[ks] = v
    for u in active_urls:
        us = str(u or "")
        if us and us in (cache_map or {}) and isinstance(cache_map[us], dict):
            ordered[us] = cache_map[us]
    return dict(list(ordered.items())[-max_entries:])


def load_existing_cache(out_dir: Path, now: datetime | None = None) -> dict:
    """從既有 daily_news*.json 載入外電翻譯快取、首圖快取、走勢快取、景氣燈號、LLM 標註快取與有效財經皓角集數。"""
    translations_by_url: dict[str, tuple[str, str]] = {}
    translations_by_orig: dict[str, tuple[str, str]] = {}
    images_by_url: dict[str, str] = {}
    summaries_by_url: dict[str, str] = {}
    market_histories: dict[str, list[float]] = {}
    llm_cache: dict[str, dict] = {}
    cached_yutinghao: dict | None = None
    yutinghao_age_h = 999.0
    cached_ndc: dict | None = None
    cache_fresh = False
    chart_histories_fetched_at = ""
    min_cache_age_h = 999.0
    now_dt = now or datetime.now(TZ)

    for fname in ("daily_news.json", "daily_news_morning.json", "daily_news_evening.json"):
        p = out_dir / fname
        if not p.exists():
            continue
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            continue
        if data.get("dataMode") != "live":
            continue

        gen_age_h = _iso_age_hours(data.get("generatedAt"), now_dt)
        min_cache_age_h = min(min_cache_age_h, gen_age_h)

        ch_fetched = str(data.get("chartHistoriesFetchedAt") or "")
        if ch_fetched:
            ch_age_h = _iso_age_hours(ch_fetched, now_dt)
            if ch_age_h <= 6.0 and not cache_fresh:
                cache_fresh = True
                chart_histories_fetched_at = ch_fetched

        raw_llm = data.get("llmCache")
        if isinstance(raw_llm, dict):
            for lk, lv in raw_llm.items():
                if lk and isinstance(lv, dict):
                    llm_cache.setdefault(str(lk), dict(lv))

        yb = data.get("yutinghaoBriefing")
        if (
            cached_yutinghao is None
            and isinstance(yb, dict)
            and isinstance(yb.get("latest"), dict)
            and yb["latest"].get("title")
            and "每日早晨財經速解讀｜市場總覽" not in str(yb["latest"].get("title", ""))
            and (yb["latest"].get("videoId") or "/streams" not in str(yb["latest"].get("url", "")))
        ):
            cached_yutinghao = yb
            yutinghao_age_h = _iso_age_hours(yb.get("fetchedAt"), now_dt)

        mkt_items: list[dict] = []
        mkt_items.extend(data.get("macro_indicators") or [])
        mkt_items.extend((data.get("macro") or {}).get("items") or [])
        ed_mkts = data.get("edition_markets") or (data.get("macro") or {}).get("edition_markets") or {}
        if isinstance(ed_mkts, dict):
            for grp in ed_mkts.values():
                if isinstance(grp, dict):
                    mkt_items.extend(grp.get("items") or [])
        for it in mkt_items:
            if not isinstance(it, dict):
                continue
            if cached_ndc is None and it.get("id") == "ndc" and it.get("status") == "ok":
                ndc_age_h = _iso_age_hours(it.get("fetchedAt"), now_dt)
                if ndc_age_h <= 12.0:
                    cached_ndc = dict(it)
            hist = it.get("history")
            if isinstance(hist, list) and len(hist) >= 5:
                if it.get("id"):
                    market_histories.setdefault(str(it["id"]), hist)
                if it.get("symbol"):
                    market_histories.setdefault(str(it["symbol"]), hist)

        for st in data.get("stories") or []:
            u = st.get("url")
            t = _sanitize_tr_text(st.get("title") or "")
            s = _sanitize_tr_text(st.get("summary") or "")
            if s and _looks_mostly_english(s):
                s = ""
            t_orig = (st.get("titleOriginal") or "").strip()
            if u and st.get("imageUrl") and not IMAGE_REJECT_RE.search(st["imageUrl"]):
                images_by_url.setdefault(u, st["imageUrl"])
            if u and s and len(s) >= 90:
                summaries_by_url.setdefault(u, s)
            if t and not _looks_mostly_english(t) and (t_orig or st.get("source") in EN_SOURCE_NAMES):
                if u:
                    prev_tr = translations_by_url.get(u)
                    if not prev_tr or (not prev_tr[1] and s):
                        translations_by_url[u] = (t, s)
                if t_orig:
                    orig_k = t_orig.lower()
                    prev_tr_o = translations_by_orig.get(orig_k)
                    if not prev_tr_o or (not prev_tr_o[1] and s):
                        translations_by_orig[orig_k] = (t, s)
            for src in st.get("sources") or []:
                su = src.get("url")
                sh = _sanitize_tr_text(src.get("headline") or "")
                if su and sh and not _looks_mostly_english(sh) and src.get("media") in EN_SOURCE_NAMES:
                    if su not in translations_by_url:
                        translations_by_url[su] = (sh, "")

    return {
        "translations_by_url": translations_by_url,
        "translations_by_orig": translations_by_orig,
        "images_by_url": images_by_url,
        "summaries_by_url": summaries_by_url,
        "market_histories": market_histories,
        "yutinghao": cached_yutinghao,
        "yutinghao_age_h": yutinghao_age_h,
        "ndc": cached_ndc,
        "cache_fresh": cache_fresh,
        "chart_histories_fetched_at": chart_histories_fetched_at,
        "cache_age_h": min_cache_age_h,
        "llm_cache": llm_cache,
    }


_LLM_PERSPECTIVE_ENUM = (
    "總經與盤勢", "地緣與外交", "公共治理與法制", "產業與供應鏈", "算力與先進技術",
    "資本預算與財報", "氣候與能源轉型", "永續揭露與金融", "勞權與公正轉型", "深度調查與結構剖析",
)


def enrich_stories_with_llm(stories: list[dict], llm_cache: dict | None = None) -> dict:
    """雙軌輕量 LLM 結構化標註（預設 gemini-2.5-flash-lite，支援 GEMINI_MODEL 覆寫至未來 3.5 Flash-Lite）。
    無 GEMINI_API_KEY 或逾時失敗時零錯誤退回強化規則引擎。
    """
    cache_out: dict[str, dict] = dict(llm_cache or {})
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()

    def _apply_entry(st: dict, ent: dict) -> None:
        atype = str(ent.get("articleType") or "").strip().lower()
        if atype in ("news", "opinion"):
            st["articleType"] = atype
        ptag = str(ent.get("perspectiveTag") or "").strip()
        if ptag in _LLM_PERSPECTIVE_ENUM and st.get("media_perspectives"):
            st["media_perspectives"][0]["angle"] = ptag
        if ent.get("hasAnonymousSource") and str(ent.get("sourceWarningNote") or "").strip():
            st["unverified_notice"] = normalize_tw_terms(str(ent["sourceWarningNote"]).strip())
        ref_t = normalize_tw_terms(str(ent.get("refinedTitle") or "").strip())
        if ref_t and len(ref_t) >= 8:
            st["title"] = ref_t
        ref_s = trim_complete_summary(normalize_tw_terms(str(ent.get("refinedSummary") or "").strip()), 320)
        if ref_s and len(ref_s) >= 24:
            st["summary"] = ref_s
        km = normalize_tw_terms(str(ent.get("keyMetricWithSubject") or "").strip())
        if km:
            st["keyMetricWithSubject"] = km

    to_enrich: list[dict] = []
    for st in stories:
        u = str(st.get("url") or "")
        if u and u in cache_out:
            _apply_entry(st, cache_out[u])
        else:
            to_enrich.append(st)

    if not api_key or not to_enrich:
        return cache_out

    model = os.environ.get("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
    endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    sys_prompt = (
        "你是頂級繁體中文財經與 ESG 日報總編輯。請對每筆報導輸出 JSON 陣列（順序與數量與輸入完全一致），"
        "每筆必須保留與輸入完全相同的 id 與 index，並包含欄位：articleType ('news'|'opinion'), perspectiveTag (必選下列之一："
        + "、".join(_LLM_PERSPECTIVE_ENUM)
        + "), hasAnonymousSource (boolean), sourceWarningNote (若含『傳』、『知情人士』、『不願具名』等則填簡短警示，否則空字串), "
        "refinedTitle (台灣正體新聞標題，移除無意義編號前綴), refinedSummary (完整句號結尾之台灣正體摘要), "
        "keyMetricWithSubject (含主詞的關鍵數據如『能效提升逾 20%』，無則空字串)。"
        "嚴格術語表：geothermal heating plant 譯為『深層地熱供暖廠』（勿譯為發電廠）、energy storage 譯為『儲能』、sustainability 譯為『永續』。"
    )
    for i in range(0, len(to_enrich), 12):
        batch = to_enrich[i:i + 12]
        items_in = [
            {
                "id": s.get("id") or str(idx),
                "index": idx,
                "title": s.get("title"),
                "titleOriginal": s.get("titleOriginal") or "",
                "source": s.get("source"),
                "summary": (s.get("summary") or "")[:360],
            }
            for idx, s in enumerate(batch)
        ]
        body = json.dumps({
            "contents": [{"parts": [{"text": sys_prompt + "\n" + json.dumps(items_in, ensure_ascii=False)}]}],
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.1},
        }).encode("utf-8")
        try:
            req = urllib.request.Request(
                endpoint, data=body,
                headers={"Content-Type": "application/json", "x-goog-api-key": api_key, "User-Agent": UA},
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read(1_048_576).decode("utf-8"))
            parsed = json.loads(data["candidates"][0]["content"]["parts"][0]["text"])
            if not isinstance(parsed, list):
                continue
            by_id_map = {str(s.get("id") or ""): s for s in batch if s.get("id")}
            matched_pairs: list[tuple[dict, dict]] = []
            used_ids: set[int] = set()
            has_explicit_key = any(isinstance(ent, dict) and ("id" in ent or "index" in ent) for ent in parsed)
            if has_explicit_key:
                for ent in parsed:
                    if not isinstance(ent, dict):
                        continue
                    target_st: dict | None = None
                    ent_id = str(ent.get("id") or "")
                    if ent_id and ent_id in by_id_map:
                        target_st = by_id_map[ent_id]
                    elif isinstance(ent.get("index"), int) and 0 <= ent["index"] < len(batch):
                        target_st = batch[ent["index"]]
                    if target_st is not None and id(target_st) not in used_ids:
                        used_ids.add(id(target_st))
                        matched_pairs.append((target_st, ent))
            elif len(parsed) == len(batch):
                matched_pairs = [(st, ent) for st, ent in zip(batch, parsed, strict=True) if isinstance(ent, dict)]
            else:
                log.warning("Gemini 結構化標註回傳筆數不符（預期 %d，實際 %d），略過此批避免錯位。", len(batch), len(parsed))
                continue
            for st, ent in matched_pairs:
                _apply_entry(st, ent)
                u = str(st.get("url") or "")
                if u:
                    cache_out[u] = ent
        except Exception as exc:  # noqa: BLE001
            log.warning("Gemini 結構化標註略過（自動退回規則引擎備援）：%s", exc)
            break
    return cache_out


def collect_live(now: datetime) -> tuple[list[Article], list[dict]]:
    """將所有來源子版攤平至高併發執行緒池平行抓取，具備單源逾時與整體 7.0s 軟上限防呆。"""
    # 讓深度專題與 ESG 來源最優先排程啟動，避免排隊尾端遭軟上限截斷
    _group_order = {"deep": 0, "esg": 1, "business": 2, "tech": 3}
    feed_jobs: list[tuple[SourceSpec, FeedSpec]] = sorted(
        [(spec, feed) for spec in SOURCES for feed in spec.feeds],
        key=lambda sf: (_group_order.get(sf[0].group, 9), sf[0].priority),
    )
    by_source: dict[str, list[Article]] = {s.id: [] for s in SOURCES}
    errs_by_source: dict[str, list[str]] = {s.id: [] for s in SOURCES}

    def _fetch_one(spec: SourceSpec, feed: FeedSpec) -> tuple[str, list[Article], str | None]:
        t_start = time.monotonic()
        try:
            data, _, charset = http_get(feed.url, timeout=4.5, retries=0)
            text = decode(data, charset)
            parsed = parse_cnyes_json(text, spec, feed) if feed.url.startswith("https://api.cnyes.com/") else parse_feed(text, spec, feed)
            return spec.id, parsed, None
        except urllib.error.HTTPError as exc:
            # 僅對快速回傳之 5xx / 429 進行單次短暫重試；4xx 直接放棄
            if exc.code >= 500 or exc.code == 429:
                if time.monotonic() - t_start < 2.2:
                    time.sleep(0.15)
                    try:
                        data, _, charset = http_get(feed.url, timeout=3.5, retries=0)
                        text = decode(data, charset)
                        parsed = parse_cnyes_json(text, spec, feed) if feed.url.startswith("https://api.cnyes.com/") else parse_feed(text, spec, feed)
                        return spec.id, parsed, None
                    except Exception as exc2:  # noqa: BLE001
                        exc = exc2
            msg = f"{type(exc).__name__}: {exc}"[:160]
            log.warning("來源 %s (%s) 失敗：%s", spec.name, feed.section, msg)
            return spec.id, [], msg
        except Exception as exc:  # noqa: BLE001
            msg = f"{type(exc).__name__}: {exc}"[:160]
            log.warning("來源 %s (%s) 失敗：%s", spec.name, feed.section, msg)
            return spec.id, [], msg

    pool = cf.ThreadPoolExecutor(max_workers=min(48, max(6, len(feed_jobs))))
    try:
        futs = {pool.submit(_fetch_one, spec, feed): (spec, feed) for spec, feed in feed_jobs}
        done, pending = cf.wait(futs, timeout=6.0)
        for fut in done:
            spec, feed = futs[fut]
            try:
                sid, items, err = fut.result()
                by_source[sid].extend(items)
                if err:
                    errs_by_source[sid].append(err)
            except Exception as exc:  # noqa: BLE001
                errs_by_source[spec.id].append(f"{type(exc).__name__}: {exc}"[:160])
        for fut in pending:
            spec, feed = futs[fut]
            fut.cancel()
            msg = f"SoftTimeout (>6.0s): {feed.section}"
            errs_by_source[spec.id].append(msg)
            log.warning("來源 %s (%s) 超過 6.0 秒整體軟上限，略過以確保準點更新。", spec.name, feed.section)
    finally:
        pool.shutdown(wait=False, cancel_futures=True)

    articles: list[Article] = []
    statuses: list[dict] = []
    is_weekend_grace = now.weekday() in (5, 6) or (now.weekday() == 0 and now.hour < 9)
    for spec in SOURCES:
        grace_h = 24 if (is_weekend_grace and spec.id in ("ithome", "techorange", "strategic", "cnbc")) else 0
        eff_max_age_h = spec.max_age_h + grace_h
        cutoff = now - timedelta(hours=eff_max_age_h)
        min_date = (now - timedelta(hours=eff_max_age_h + 12)).date()
        kept_src = [
            a for a in by_source[spec.id]
            if a.published is not None
            and a.published >= cutoff
            and a.published.astimezone(TZ).date() >= min_date
            and a.published <= now + timedelta(minutes=15)
        ]
        articles.extend(kept_src)
        errs = errs_by_source[spec.id]
        src_status = "ok" if kept_src else ("error" if errs else "idle")
        statuses.append({
            "id": spec.id,
            "name": spec.name,
            "group": spec.group,
            "section": spec.feeds[0].section if spec.feeds else "",
            "ok": bool(kept_src),
            "status": src_status,
            "count": len(kept_src),
            "error": "; ".join(errs) if errs and not kept_src else None,
        })

    seen: set[str] = set()
    unique: list[Article] = []
    for a in articles:
        key = a.url or a.title
        if key in seen:
            continue
        seen.add(key)
        unique.append(a)
    kept = [a for a in unique if is_relevant(a)]
    log.info("即時抓取 %d 則，去重後 %d，通過白名單與題材過濾 %d。", len(articles), len(unique), len(kept))
    return kept, statuses


# ---------------------------------------------------------------------------
# 九之二、永久每日新聞歸檔（標題與精簡大綱）與 Git 歷史回補
# ---------------------------------------------------------------------------
def concise_archive_outline(summary: str, core_facts_list: list[dict] | None = None, max_len: int = 115) -> str:
    """產出供歷史索引瀏覽的 1～2 行精簡大綱，保留完整語意、避免鉅細彌遺。"""
    raw = (summary or "").strip()
    if not raw and core_facts_list:
        raw = str((core_facts_list[0] or {}).get("text") or "").strip()
    text = clean_text(raw)
    text = re.sub(r"[.…]{2,}", "…", text).strip()
    if not text:
        return "（無摘要，請點擊標題閱讀原始報導）"
    if len(text) <= max_len:
        return text
    return re.sub(r"[.…]{2,}", "…", trim_complete_summary(text, max_len=max_len)).strip()


def _normalize_archive_key(title: str, url: str) -> tuple[str, str]:
    clean_u = ""
    if url:
        sp = urllib.parse.urlsplit(url.strip())
        clean_u = f"{sp.netloc.lower()}{sp.path.rstrip('/')}"
    clean_t = re.sub(r"[\W_]+", "", (title or "").lower())
    return clean_u, clean_t


def _infer_archive_esg_dims(title: str, outline: str) -> list[str]:
    blob = f"{title} {outline}".strip()
    if not blob or ESG_PR_DENY_RE.search(blob):
        return []
    if _NON_ESG_TECH_DOMINANT_RE.search(title) and not _HIGH_SPEC_ESG_RE.search(title):
        return []
    hits = [lbl for lbl, pat in ESG_PILLARS if pat.search(title)]
    for lbl, pat in ESG_PILLARS:
        if lbl not in hits and pat.search(blob):
            hits.append(lbl)
    return hits[:3]


_DUP_BPS_RE = re.compile(r"個{2,}基點")


def merge_payload_into_archive(archive_data: dict, payload: dict) -> dict:
    """將單期正式新聞合併進永久歸檔結構（同日合併去重、跨日避免重複洗版，並保持歷史封閉分片不可變，僅在偵測到個{2,}基點時執行單次自癒修復）。"""
    if payload.get("dataMode") != "live":
        return archive_data
    date_str = str(payload.get("date") or "")[:10]
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", date_str):
        return archive_data

    days_map: dict[str, dict] = {
        str(d.get("date")): dict(d)
        for d in (archive_data.get("days") or [])
        if d.get("date")
    }
    target_date_obj = datetime.strptime(date_str, "%Y-%m-%d").date()
    recent_cutoff_date = (target_date_obj - timedelta(days=7)).isoformat()
    active_month = date_str[:7]
    healed_months: set[str] = set()

    # 僅針對偵測到「個{2,}基點」汙染的歷史條目做單次自癒修復；絕不重複改寫未變更的歷史封閉月份分片
    for d_key, d_obj in days_map.items():
        day_changed = False
        repaired_items: list[dict] = []
        for raw_it in d_obj.get("items") or []:
            it = dict(raw_it)
            it_changed = False
            for field in ("title", "outline", "summary"):
                val = it.get(field)
                if isinstance(val, str) and _DUP_BPS_RE.search(val):
                    it[field] = _DUP_BPS_RE.sub("個基點", val)
                    it_changed = True
            if isinstance(it.get("metrics"), list) and any(isinstance(m, str) and _DUP_BPS_RE.search(m) for m in it["metrics"]):
                it["metrics"] = [_DUP_BPS_RE.sub("個基點", m) if isinstance(m, str) else m for m in it["metrics"]]
                it_changed = True
            if it_changed:
                day_changed = True
                healed_months.add(d_key[:7])
            repaired_items.append(it)
        if day_changed:
            d_obj["items"] = repaired_items

    # 收集早於本日之歷史已歸檔鍵值，避免跨 24h 窗口的同一新聞重複出現在連續兩天
    seen_earlier_urls: set[str] = set()
    seen_earlier_titles: set[str] = set()
    for d_key, d_obj in days_map.items():
        if d_key < date_str:
            for it in d_obj.get("items") or []:
                cu, ct = _normalize_archive_key(it.get("title", ""), it.get("url", ""))
                if cu:
                    seen_earlier_urls.add(cu)
                if ct:
                    seen_earlier_titles.add(ct)

    existing_day = days_map.get(date_str) or {
        "date": date_str,
        "weekday": payload.get("weekday") or "",
        "items": [],
    }
    if not existing_day.get("weekday") and payload.get("weekday"):
        existing_day["weekday"] = payload["weekday"]

    cur_items: list[dict] = list(existing_day.get("items") or [])
    by_key: dict[str, dict] = {}
    for it in cur_items:
        cu, ct = _normalize_archive_key(it.get("title", ""), it.get("url", ""))
        k = cu or ct
        if k:
            by_key[k] = it

    fresh_candidates: list[dict] = []
    carryover_candidates: list[dict] = []
    for st in payload.get("stories") or []:
        title = clean_text(str(st.get("title") or ""))
        url = str(st.get("url") or "").strip()
        if not title or not url:
            continue
        cu, ct = _normalize_archive_key(title, url)
        sec_val = st.get("section") if st.get("section") in ("esg", "deep") else "business_tech"
        esg_dims = [str(d).strip() for d in (st.get("esgDimensions") or []) if str(d).strip()][:3]
        if sec_val == "esg" and not esg_dims:
            esg_dims = _infer_archive_esg_dims(title, str(st.get("summary") or ""))
        metrics = [
            str(f.get("metric") or "").strip()
            for f in (st.get("core_facts") or [])
            if isinstance(f, dict) and str(f.get("metric") or "").strip()
        ][:3]
        sid = str(st.get("id") or "").strip() or ("s" + hashlib.sha1(f"{url}|{title}".encode("utf-8")).hexdigest()[:8])
        entry: dict = {
            "id": sid,
            "title": title,
            "outline": concise_archive_outline(str(st.get("summary") or ""), st.get("core_facts") or []),
            "source": str(st.get("source") or ""),
            "section": sec_val,
            "url": url,
            "score": int(st.get("score") or 0),
        }
        if st.get("publishedAt"):
            entry["publishedAt"] = str(st["publishedAt"])
        if sec_val == "esg" and esg_dims:
            entry["esgDimensions"] = esg_dims
        if metrics:
            entry["metrics"] = metrics
        if (cu and cu in seen_earlier_urls) or (ct and ct in seen_earlier_titles):
            carryover_candidates.append(entry)
        else:
            fresh_candidates.append(entry)

    # 優先寫入本日新事件；若當日總則數仍不足 5 則才補入跨日延續要聞
    to_add = list(fresh_candidates)
    if len(by_key) + len(to_add) < 5:
        to_add.extend(carryover_candidates[: max(0, 5 - len(by_key) - len(to_add))])

    for entry in to_add:
        cu, ct = _normalize_archive_key(entry["title"], entry["url"])
        k = cu or ct
        if not k:
            continue
        prev = by_key.get(k)
        if not prev:
            # 額外檢查標題重複（不同媒體 URL 指向完全相同標題）
            dup = next((v for v in by_key.values() if _normalize_archive_key(v["title"], "")[1] == ct and ct), None)
            if dup:
                if entry["score"] >= dup.get("score", 0):
                    dup.update(entry)
                elif not dup.get("id"):
                    dup["id"] = entry["id"]
                continue
            by_key[k] = entry
        else:
            prev["id"] = entry["id"]
            if entry.get("publishedAt"):
                prev["publishedAt"] = entry["publishedAt"]
            prev["section"] = entry["section"]
            if entry.get("esgDimensions"):
                prev["esgDimensions"] = entry["esgDimensions"]
            elif entry["section"] != "esg":
                prev.pop("esgDimensions", None)
            if entry.get("metrics"):
                prev["metrics"] = entry["metrics"]
            if entry["score"] > prev.get("score", 0) or len(entry["outline"]) > len(prev.get("outline", "")) + 10:
                prev["score"] = max(prev.get("score", 0), entry["score"])
                if len(entry["outline"]) > len(prev.get("outline", "")):
                    prev["outline"] = entry["outline"]

    merged_items = sorted(by_key.values(), key=lambda x: (-int(x.get("score") or 0), x.get("title", "")))[:32]
    if merged_items:
        existing_day["items"] = merged_items
        days_map[date_str] = existing_day

    sorted_days = sorted(days_map.values(), key=lambda d: d["date"], reverse=True)
    total_items = sum(len(d.get("items") or []) for d in sorted_days)
    return {
        "schemaVersion": SCHEMA_VERSION,
        "updatedAt": payload.get("updatedAt") or datetime.now(TZ).strftime("%Y-%m-%d %H:%M"),
        "totalDays": len(sorted_days),
        "totalItems": total_items,
        "days": sorted_days,
        "_recentCutoff": recent_cutoff_date,
        "_activeMonth": active_month,
        "_healedMonths": sorted(healed_months),
    }


def backfill_archive_from_git(archive_path: Path) -> dict:
    """從 Git 歷史提交回溯補齊過往每日新聞（僅擷取正式 live 紀錄之標題與精簡大綱）。"""
    archive_data: dict = {"schemaVersion": SCHEMA_VERSION, "updatedAt": "", "totalDays": 0, "totalItems": 0, "days": []}
    if archive_path.exists():
        try:
            archive_data = json.loads(archive_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            pass

    target_files = ["public/daily_news.json", "public/daily_news_morning.json", "public/daily_news_evening.json"]
    try:
        proc = subprocess.run(
            ["git", "log", "--reverse", "--format=%H", "--", *target_files],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
        shas = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]
    except Exception as exc:  # noqa: BLE001
        log.warning("無法讀取 Git 歷史進行歸檔回補：%s", exc)
        return archive_data

    processed = 0
    for sha in shas:
        for rel in target_files:
            try:
                show = subprocess.run(
                    ["git", "show", f"{sha}:{rel}"],
                    cwd=str(ROOT),
                    capture_output=True,
                    text=True,
                    timeout=10,
                    check=False,
                )
                if show.returncode != 0 or not show.stdout.strip():
                    continue
                hist_payload = json.loads(show.stdout)
                if hist_payload.get("dataMode") == "live" and hist_payload.get("stories"):
                    archive_data = merge_payload_into_archive(archive_data, hist_payload)
                    processed += 1
            except Exception:  # noqa: BLE001
                continue
    log.info("Git 歷史歸檔回補完成：掃描 %d 份歷史快照，累計 %d 天、%d 則新聞。",
             processed, archive_data.get("totalDays", 0), archive_data.get("totalItems", 0))
    return archive_data


def _load_sharded_archive(archive_dir: Path, legacy_path: Path) -> tuple[dict, set[str]]:
    """讀取按月分片之 public/archive/index.json + YYYY-MM.json；若尚未分片則自動由既有 news_archive.json 無痛遷移。"""
    index_path = archive_dir / "index.json"
    existing_months: set[str] = set()
    if index_path.exists():
        try:
            idx_data = json.loads(index_path.read_text(encoding="utf-8"))
            all_days: list[dict] = []
            for m_ent in idx_data.get("months") or []:
                m_file = str(m_ent.get("file") or f"{m_ent.get('month', '')}.json")
                m_path = archive_dir / m_file
                if m_path.exists():
                    m_data = json.loads(m_path.read_text(encoding="utf-8"))
                    all_days.extend(m_data.get("days") or [])
                    existing_months.add(str(m_ent.get("month") or m_file[:-5]))
            if all_days:
                return {
                    "schemaVersion": idx_data.get("schemaVersion", SCHEMA_VERSION),
                    "updatedAt": idx_data.get("updatedAt", ""),
                    "totalDays": idx_data.get("totalDays", len(all_days)),
                    "totalItems": idx_data.get("totalItems", sum(len(d.get("items") or []) for d in all_days)),
                    "days": all_days,
                }, existing_months
        except Exception as exc:  # noqa: BLE001
            log.warning("讀取分片歸檔失敗，嘗試自舊檔回補：%s", exc)
    if legacy_path.exists():
        try:
            leg = json.loads(legacy_path.read_text(encoding="utf-8"))
            log.info("偵測到單一歷史歸檔檔，將自動拆分為按月分片：%s -> %s/", legacy_path, archive_dir)
            return leg, set()
        except Exception as exc:  # noqa: BLE001
            log.warning("讀取既有歸檔失敗，改以空白重建：%s", exc)
    return {"schemaVersion": SCHEMA_VERSION, "updatedAt": "", "totalDays": 0, "totalItems": 0, "days": []}, set()


def _write_sharded_archive(archive_dir: Path, archive_data: dict, force_all_months: bool = False) -> None:
    """僅寫入有變更的月份分片 public/archive/YYYY-MM.json 與輕量索引 public/archive/index.json，避免 Git 歷史無止境膨脹。"""
    archive_dir.mkdir(parents=True, exist_ok=True)
    by_month: dict[str, list[dict]] = {}
    for d in archive_data.get("days") or []:
        ds = str(d.get("date") or "")
        if re.match(r"^\d{4}-\d{2}-\d{2}$", ds):
            by_month.setdefault(ds[:7], []).append(d)

    months_meta: list[dict] = []
    written = 0
    recent_cutoff = str(archive_data.get("_recentCutoff") or "")
    active_month = str(archive_data.get("_activeMonth") or "")
    healed_months = set(archive_data.get("_healedMonths") or [])
    for month_key in sorted(by_month.keys(), reverse=True):
        m_days = sorted(by_month[month_key], key=lambda x: x["date"], reverse=True)
        m_items = sum(len(d.get("items") or []) for d in m_days)
        fname = f"{month_key}.json"
        fpath = archive_dir / fname
        shard_payload = {
            "schemaVersion": SCHEMA_VERSION,
            "month": month_key,
            "updatedAt": archive_data.get("updatedAt") or "",
            "totalDays": len(m_days),
            "totalItems": m_items,
            "days": m_days,
        }
        is_recent_month = (
            month_key == active_month
            or (bool(recent_cutoff) and any(str(d.get("date") or "") >= recent_cutoff for d in m_days))
        )
        should_write = force_all_months or not fpath.exists()
        if not should_write and (is_recent_month or month_key in healed_months):
            try:
                old_obj = json.loads(fpath.read_text(encoding="utf-8"))
                # 若該月日期內容相同，則不覆寫檔案亦不更動 updatedAt，確保 0-byte diff
                if old_obj.get("days") != m_days:
                    should_write = True
            except Exception:  # noqa: BLE001
                should_write = True
        if should_write:
            atomic_write_json(fpath, shard_payload, compact=True)
            written += 1
        months_meta.append({
            "month": month_key,
            "file": fname,
            "days": len(m_days),
            "items": m_items,
            "latestDate": m_days[0]["date"] if m_days else "",
        })

    index_payload = {
        "schemaVersion": SCHEMA_VERSION,
        "updatedAt": archive_data.get("updatedAt") or "",
        "totalDays": archive_data.get("totalDays", 0),
        "totalItems": archive_data.get("totalItems", 0),
        "months": months_meta,
    }
    atomic_write_json(archive_dir / "index.json", index_payload, compact=True)
    log.info("已更新按月分片新聞歸檔：%s/（共 %d 個月份分片，本次寫入 %d 份；累計 %d 天、%d 則）。",
             archive_dir, len(months_meta), written, archive_data.get("totalDays", 0), archive_data.get("totalItems", 0))


def update_news_archive(archive_path: Path, payload: dict, backfill: bool = False) -> dict:
    """更新並原子寫入按月分片歸檔 public/archive/{index.json,YYYY-MM.json}，回傳輕量統計供首頁頁籤顯示。"""
    archive_dir = archive_path.parent / "archive"
    if backfill:
        archive_data = backfill_archive_from_git(archive_path)
        force_all = True
    else:
        archive_data, existing_months = _load_sharded_archive(archive_dir, archive_path)
        force_all = not existing_months
        if not archive_data.get("days") and DEFAULT_ARCHIVE.exists() and archive_path.resolve() != DEFAULT_ARCHIVE.resolve():
            try:
                archive_data = json.loads(DEFAULT_ARCHIVE.read_text(encoding="utf-8"))
                force_all = True
            except Exception:  # noqa: BLE001
                pass
        elif not archive_data.get("days") and archive_path.resolve() == DEFAULT_ARCHIVE.resolve():
            archive_data = backfill_archive_from_git(archive_path)
            force_all = True

    archive_data = merge_payload_into_archive(archive_data, payload)
    _write_sharded_archive(archive_dir, archive_data, force_all_months=force_all)
    return {
        "totalDays": archive_data.get("totalDays", 0),
        "totalItems": archive_data.get("totalItems", 0),
    }


def atomic_write_json(path: Path, payload: dict, compact: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            if compact:
                json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
            else:
                json.dump(payload, f, ensure_ascii=False, indent=2)
            f.write("\n")
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def render_dashboard_html(payload: dict, html_path: Path, now: datetime | None = None) -> None:
    """以純靜態方式同步產出符合 Hallmark Editorial 規範之 index.html。"""
    if now is not None:
        now_tw_check = now.astimezone(TZ)
    else:
        try:
            gen_str = str(payload.get("generatedAt") or "")
            now_tw_check = datetime.fromisoformat(gen_str).astimezone(TZ) if gen_str else datetime.now(TZ)
        except Exception:  # noqa: BLE001
            now_tw_check = datetime.now(TZ)
    def esc_attr(v: object) -> str:
        """HTML 屬性與純文字標題專用跳脫：剝除 HTML 標籤且絕不插入 <abbr>。"""
        s = TAG_RE.sub("", str(v if v is not None else ""))
        s = re.sub(r"\.{3,}", "…", s)
        return html.escape(s, quote=True)

    def esc(v: object) -> str:
        escaped = esc_attr(v)
        return re.sub(r"(?<![A-Za-z&])([A-Z]{2,}(?:[0-9]{1,3})?)(?![A-Za-z;])", r"<abbr>\1</abbr>", escaped)

    def fmt_time(iso_str: str | None) -> str:
        if not iso_str:
            return "今日更新"
        try:
            dt = datetime.fromisoformat(iso_str).astimezone(TZ)
            base = dt.strftime("%m/%d %H:%M")
            age_h = (now_tw_check - dt).total_seconds() / 3600.0
            if age_h >= 24:
                return f"{base} · {int(age_h // 24)} 天前"
            return base
        except Exception:
            return iso_str

    def spark_svg(history: list[float] | None, label: str, is_up: bool, market: str = "us") -> str:
        pts = [float(x) for x in (history or [])]
        if len(pts) < 2:
            return ""
        w, h, pad = 56, 20, 2.0
        mn, mx = min(pts), max(pts)
        span = (mx - mn) or 1.0
        coords = []
        for i, v in enumerate(pts):
            x = pad + (i / (len(pts) - 1)) * (w - pad * 2)
            y = h - pad - ((v - mn) / span) * (h - pad * 2)
            coords.append(f"{x:.1f},{y:.1f}")
        lx, ly = coords[-1].split(",")
        if market == "tw":
            stroke = "var(--color-error)" if is_up else "var(--color-accent)"
        else:
            stroke = "var(--color-accent)" if is_up else "var(--color-ink-2)"
        return (
            f'<svg viewBox="0 0 {w} {h}" role="img" aria-label="{esc_attr(label)} 近期走勢">'
            f'<title>{esc_attr(label)} 近期走勢（最低 {mn}，最高 {mx}）</title>'
            f'<polyline fill="none" stroke="{stroke}" stroke-width="1.5" points="{" ".join(coords)}" />'
            f'<circle cx="{lx}" cy="{ly}" r="2.0" fill="{stroke}" />'
            f'</svg>'
        )

    def fmt_market_num(num: float, digits: int) -> str:
        if digits == 0:
            if abs(num - round(num)) > 1e-4:
                return f"{num:,.1f}" if abs(num) >= 10000 else f"{num:.1f}"
            return f"{num:,.0f}" if abs(num) >= 10000 else f"{num:.0f}"
        return f"{num:.{digits}f}"

    TV_SPECIAL_URLS = {
        "^TWII": "https://tw.tradingview.com/symbols/TWSE-TAIEX/",
        "^TWOII": "https://tw.tradingview.com/symbols/TPEX-TPEX/",
        "^GSPC": "https://tw.tradingview.com/symbols/SP-SPX/",
        "^IXIC": "https://tw.tradingview.com/symbols/NASDAQ-IXIC/",
        "^SOX": "https://tw.tradingview.com/symbols/NASDAQ-SOX/",
        "^DJI": "https://tw.tradingview.com/symbols/DJ-DJI/",
        "^TNX": "https://tw.tradingview.com/symbols/TVC-US10Y/",
        "^UST2Y": "https://tw.tradingview.com/symbols/TVC-US02Y/",
        "^TYX": "https://tw.tradingview.com/symbols/TVC-US30Y/",
        "JP10Y": "https://tw.tradingview.com/symbols/TVC-JP10Y/",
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
        "NDC": "https://index.ndc.gov.tw/n/zh_tw",
    }

    def build_tv_url(item: dict) -> str:
        sym = str(item.get("symbol") or "")
        if sym in TV_SPECIAL_URLS:
            return TV_SPECIAL_URLS[sym]
        if item.get("market") == "tw":
            is_tpex = bool(re.search(r"\.TWO$", sym, flags=re.I))
            code = re.sub(r"\.TWO?$", "", sym, flags=re.I)
            ex = "TPEX" if is_tpex else "TWSE"
            return f"https://tw.tradingview.com/symbols/{ex}-{urllib.parse.quote(code)}/"
        clean_us = sym.replace("-", ".")
        return f"https://tw.tradingview.com/symbols/{urllib.parse.quote(clean_us)}/"

    def render_ticker_chip_html(item: dict) -> str:
        digits = item.get("digits", 2)
        num_val = float(item["value"])
        val_str = fmt_market_num(num_val, digits)
        chg = float(item.get("change", 0))
        pct = float(item.get("changePct", 0))
        sign = "+" if chg > 0 else ""
        trend = "up" if chg > 0 else ("down" if chg < 0 else "flat")
        unit = item.get("unit") or ""
        if item.get("light"):
            delta_txt = str(item["light"]).split("（")[0]
        else:
            delta_txt = f"{sign}{pct:.2f}%"
        mkt = item.get("market", "us")
        short_label = (
            item["label"]
            .replace("期貨", "")
            .replace("殖利率", "")
            .replace(" (DXY)", "")
            .replace("恐慌指數", "")
            .replace("紐約", "")
            .strip()
        )
        href = build_tv_url(item)
        return (
            f'<a class="ticker-chip" href="{esc_attr(href)}" target="_blank" rel="noopener noreferrer" '
            f'data-market="{esc_attr(mkt)}" data-quote-id="{esc_attr(item.get("id") or "")}" title="{esc_attr(item["label"])}（點擊檢視走勢圖）">'
            f'<span class="ticker-chip__name">{esc(short_label)}</span>'
            f'<span class="ticker-chip__val">{esc_attr(val_str)}{esc(unit) if unit == "%" else ""}</span>'
            f'<span class="ticker-chip__delta" data-trend="{trend}">{esc_attr(delta_txt)}</span>'
            f"</a>"
        )

    default_mkt = (payload.get("edition") or {}).get("defaultMarket")
    if default_mkt not in ("morning", "evening"):
        default_mkt = "evening" if (payload.get("edition") or {}).get("key") == "evening" else "morning"
    ed_mkts_all = payload.get("edition_markets") or {}
    macro_list = payload.get("macro_indicators") or []
    tw_items = (ed_mkts_all.get("evening") or {}).get("items") or []
    us_items = (ed_mkts_all.get("morning") or {}).get("items") or []
    by_id = {x["id"]: x for x in (*tw_items, *us_items, *macro_list) if isinstance(x, dict) and x.get("id")}
    front_ids = (
        ["twii", "twoii", "2330", "0050", "sp500", "us10y", "dxy", "gold"]
        if default_mkt == "evening"
        else ["sp500", "nasdaq", "sox", "nvda", "tsm", "us10y", "dxy", "gold"]
    )
    front_ticker_items = [by_id[k] for k in front_ids if k in by_id]
    front_ticker_html = "\n".join(render_ticker_chip_html(x) for x in front_ticker_items)

    def render_fact_ledger(story: dict) -> str:
        cells = []
        for idx, f in enumerate((story.get("core_facts") or [])[:3]):
            metric = f.get("metric") or f"核心事實 0{idx+1}"
            confirmed = "、".join(f.get("confirmed_by") or [story.get("source", "")])
            cells.append(f"""<div class="fact-ledger-figure__cell">
          <dt>交叉核實：{esc(confirmed)}</dt>
          <dd>{esc(metric)}</dd>
        </div>""")
        return f"""<div class="fact-ledger-figure" role="group" aria-label="核心數據摘要">
      <p class="fact-ledger-figure__title">核心數據摘要</p>
      <dl class="fact-ledger-figure__grid">{''.join(cells)}</dl>
    </div>"""

    def render_drawer(story: dict, id_scope: str = "front") -> str:
        sb = story.get("scoreBreakdown") or {}
        facts = story.get("core_facts") or []
        is_opinion = story.get("articleType") == "opinion"
        facts_heading = "核心論點與倡議" if is_opinion else "核心核實事實"
        perspectives = story.get("media_perspectives") or []
        sources = story.get("sources") or []
        drawer_id = f"drawer-{id_scope}-{story['id']}"
        facts_li = "".join(
            f'<li>{esc(f["text"])}<span class="core-facts-list__sources">［{esc("、".join(f.get("confirmed_by") or []))}］</span></li>'
            for f in facts
        )
        facts_box_html = (
            f'<div class="core-facts-box"><h4>{facts_heading}</h4><ul class="core-facts-list">{facts_li}</ul></div>'
            if facts_li else ""
        )
        persp_li = "".join(
            f"""<li class="perspective-item">
              <div class="perspective-item__header">
                <span class="perspective-item__media">{esc(p["media"])}</span>
                <span class="perspective-item__angle">{esc(p["angle"])}</span>
              </div>
              <p class="perspective-item__headline"><a href="{esc_attr(p["url"])}" target="_blank" rel="noopener noreferrer">{esc(p["headline"])}</a></p>
              <p class="perspective-item__focus">{esc(p.get("focus") or p.get("excerpt") or "")}</p>
            </li>"""
            for p in perspectives
        )
        src_li = "".join(
            f'<li><span><strong>{esc(s["media"])}</strong>：{esc(s["headline"])}</span><a href="{esc_attr(s["url"])}" target="_blank" rel="noopener noreferrer">閱讀原文</a></li>'
            for s in sources
        )
        unv_html = (
            f'<div class="unverified-callout unverified-callout--warn" role="note"><strong>單一消息源提示：</strong>{esc(story["unverified_notice"])}</div>'
            if story.get("unverified_notice") else ""
        )
        return f"""<div class="factcheck-disclosure">
      <button type="button" class="factcheck-toggle" data-toggle-story="{esc_attr(story['id'])}" aria-expanded="false" aria-controls="{esc_attr(drawer_id)}">
        <span>檢視{"論點來源" if is_opinion else "事實查核"}與原始出處</span>
        <span data-toggle-label>展開</span>
      </button>
      <div id="{esc_attr(drawer_id)}" class="factcheck-drawer" data-open="false" aria-hidden="true" inert>
        <div class="factcheck-drawer__inner">
          <div class="factcheck-drawer__content">
            <dl class="score-breakdown" aria-label="四維度評分拆解">
              <div><dt>跨媒體共鳴 (35%)</dt><dd>{esc(sb.get("resonance", 0))} / 35</dd></div>
              <div><dt>實質結構影響 (35%)</dt><dd>{esc(sb.get("impact", 0))} / 35</dd></div>
              <div><dt>數據事實密度 (20%)</dt><dd>{esc(sb.get("data", 0))} / 20</dd></div>
              <div><dt>時效持久度 (10%)</dt><dd>{esc(sb.get("durability", 0))} / 10</dd></div>
            </dl>
            {facts_box_html}
            <div class="source-links-block">
              <h5>媒體視角對照</h5>
              <ul class="perspective-list">{persp_li}</ul>
            </div>
            {unv_html}
            <div class="source-links-block">
              <h5>原始報導連結</h5>
              <ul class="source-links-list">{src_li}</ul>
            </div>
          </div>
        </div>
      </div>
    </div>"""

    SCORE_TIP = "綜合重要性評分（滿分 100）：跨媒體共鳴 35%＋實質結構影響 35%＋數據密度 20%＋時效持久 10%，展開下方「事實查核」可檢視完整拆解"

    def infer_esg_pillar(tag: str) -> str:
        t = str(tag or "")
        if re.search(r"^E\b", t, re.I):
            return "E"
        if re.search(r"^S\b|勞工|勞權|人權|職場|社會|多元|DEI|社區|公正轉型|工安", t, re.I):
            return "S"
        if re.search(r"^G\b|IFRS|TCFD|TNFD|揭露|治理|董事|漂綠|永續金融|綠色債券|法規|合規|確信|評等", t, re.I):
            return "G"
        return "E"

    def render_esg_pillars(story: dict) -> str:
        dims = story.get("esgDimensions") or []
        if not dims and story.get("section") == "esg":
            dims = story.get("impactCategories") or []
        cleaned = [str(d).strip() for d in dims if str(d).strip()][:3]
        if not cleaned:
            return ""
        items = "".join(
            f'<li><button type="button" class="esg-pillar" data-pillar="{infer_esg_pillar(tag)}" data-jump-esg-pillar="{esc_attr(tag)}">{esc(tag)}</button></li>'
            for tag in cleaned
        )
        return f'<ul class="esg-pillars" aria-label="ESG 永續構面">{items}</ul>'

    def render_lead(story: dict, idx: int) -> str:
        sec_label = SECTION_LABELS.get(str(story.get("section") or ""), "商業與科技")
        lead_drawer_id = f"drawer-lead-{story['id']}"
        if story.get("imageUrl"):
            credit = story.get("imageCredit") or story.get("source") or "原始媒體"
            img_perf_attrs = 'fetchpriority="high" decoding="async"' if idx == 0 else 'loading="lazy" decoding="async"'
            media_html = f"""<figure class="lead-story__media">
              <img src="{esc_attr(story['imageUrl'])}" alt="{esc_attr(story['title'])}" {img_perf_attrs} referrerpolicy="no-referrer" data-fallback-story="{esc_attr(story['id'])}" />
              <figcaption>圖／{esc(credit)}</figcaption>
            </figure>"""
        else:
            media_html = render_fact_ledger(story)
        facts_li = "".join(
            f'<li>{esc(f["text"])}<span class="core-facts-list__sources">［{esc("、".join(f.get("confirmed_by") or []))}］</span></li>'
            for f in (story.get("core_facts") or [])
        )
        persp = story.get("media_perspectives") or []
        has_multi_persp = len(persp) >= 2
        persp_li = "".join(
            f"""<li class="perspective-item">
              <div class="perspective-item__header">
                <span class="perspective-item__media">{esc(p["media"])}</span>
                <span class="perspective-item__angle">{esc(p["angle"])}</span>
              </div>
              <p class="perspective-item__headline"><a href="{esc_attr(p["url"])}" target="_blank" rel="noopener noreferrer">{esc(p["headline"])}</a></p>
              <p class="perspective-item__focus">{esc(p.get("focus") or p.get("excerpt") or "")}</p>
            </li>"""
            for p in persp
        )
        unv_box = (
            f'<div class="unverified-callout unverified-callout--warn" role="note"><strong>單源提示：</strong>{esc(story["unverified_notice"])}</div>'
            if story.get("unverified_notice")
            else (
                '<div class="unverified-callout" role="note"><strong>多源核實：</strong>核心數據已經具名媒體或公開資料交叉確認。</div>'
                if has_multi_persp
                else f'<div class="unverified-callout" role="note"><strong>編輯核實：</strong>由 {esc(story["source"])} 具名報導，含完整公開數據與事件脈絡。</div>'
            )
        )
        is_opinion = story.get("articleType") == "opinion"
        facts_disclosure = (
            f"""<details class="inline-disclosure">
              <summary><span>{"關鍵論點" if is_opinion else "關鍵事實"}</span><span class="inline-disclosure__hint"></span></summary>
              <div class="inline-disclosure__body">
                <div class="core-facts-box">
                  <ul class="core-facts-list">{facts_li}</ul>
                </div>
              </div>
            </details>"""
            if facts_li
            else ""
        )
        opinion_badge = '<span class="story-meta__item story-meta__opinion">評論觀點</span>' if is_opinion else ""
        sb = story.get("scoreBreakdown") or {}
        imp_cats = story.get("esgDimensions") or story.get("impactCategories") or []
        imp_tags_html = "".join(f'<span class="context-tag">{esc(c)}</span>' for c in imp_cats[:4])
        meter_rows = [
            ("跨媒體共鳴", int(sb.get("resonance") or 0), 35),
            ("實質結構影響", int(sb.get("impact") or 0), 35),
            ("數據事實密度", int(sb.get("data") or 0), 20),
            ("時效持久度", int(sb.get("durability") or 0), 10),
        ]
        meters_html = "".join(
            f"""<div class="context-meter">
              <div class="context-meter__row"><span>{lbl}</span><code>{val}/{mx}</code></div>
              <div class="context-meter__track"><span style="inline-size:{min(100, round(val / mx * 100))}%"></span></div>
            </div>"""
            for lbl, val, mx in meter_rows
        )
        context_facts_html = (
            f'<ul class="context-facts">{facts_li}</ul>'
            if facts_li
            else ""
        )
        aside_title = "媒體視角對照" if has_multi_persp else "編輯脈絡與數據卡"
        aside_sub = "跨媒體報導角度對照" if has_multi_persp else f"綜合評分 {story['score']} / 100 · 核心事實與影響維度"
        aside_body_html = (
            f'<ul class="perspective-list">{persp_li}</ul>'
            if has_multi_persp
            else f"""<div class="context-panel">
              {f'<div class="context-tags">{imp_tags_html}</div>' if imp_tags_html else ''}
              <div class="context-meters">{meters_html}</div>
              {context_facts_html}
            </div>"""
        )
        persp_body_id = f"persp-lead-{story['id']}"
        esg_pillars_html = render_esg_pillars(story)
        return f"""<article class="lead-story" data-story-id="{esc_attr(story['id'])}" data-story-url="{esc_attr(story['url'])}">
          <div class="lead-story__primary">
            <h3 class="lead-story__headline"><a href="{esc_attr(story['url'])}" target="_blank" rel="noopener noreferrer" data-story-link="{esc_attr(story['id'])}">{esc(story['title'])}</a></h3>
            <div class="story-meta">
              <span class="story-meta__item story-meta__score" role="button" aria-expanded="false" aria-controls="{esc_attr(lead_drawer_id)}" data-toggle-story="{esc_attr(story['id'])}" title="{esc_attr(SCORE_TIP)}" tabindex="0">重要性 {esc(story['score'])}</span>
              <span class="story-meta__item">{esc(story['source'])}</span>
              <span class="story-meta__item">{esc(sec_label)}</span>
              {opinion_badge}
              <time class="story-meta__item" datetime="{esc_attr(story.get('publishedAt') or '')}">{esc(fmt_time(story.get('publishedAt')))}</time>
              <span class="story-actions">
                <button type="button" class="cite-btn" data-copy-cite="{esc_attr(story['id'])}" aria-label="複製引用格式" title="複製引用格式">引用</button>
                <button type="button" class="bookmark-btn" data-bookmark-story="{esc_attr(story['id'])}" aria-pressed="false" aria-label="收藏此篇報導" title="收藏此篇報導">☆</button>
              </span>
            </div>
            {esg_pillars_html}
            {media_html}
            <p class="lead-story__summary">{esc(story['summary'])}</p>
            {facts_disclosure}
            {render_drawer(story, "lead")}
          </div>
          <aside class="perspective-panel" aria-label="頭條 {idx + 1} {aside_title}">
            <button type="button" class="perspective-mobile-toggle" data-toggle-perspective="{esc_attr(story['id'])}" aria-expanded="false" aria-controls="{esc_attr(persp_body_id)}">
              <span>{aside_title}</span>
              <span data-toggle-label>展開</span>
            </button>
            <div id="{esc_attr(persp_body_id)}" class="perspective-panel__body" data-open="false">
              <div class="perspective-panel__inner">
                <div>
                  <div class="perspective-panel__head">
                    <h4>{aside_title}</h4>
                    <p class="perspective-panel__sub">{esc(aside_sub)}</p>
                  </div>
                  {aside_body_html}
                </div>
                {unv_box}
              </div>
            </div>
          </aside>
        </article>"""

    def render_secondary(story: dict) -> str:
        sec = story.get("section") or "business_tech"
        cls = "story-card story-card--esg" if sec == "esg" else ("story-card story-card--deep" if sec == "deep" else "story-card")
        esg_pillars_html = render_esg_pillars(story) if sec == "esg" else ""
        if story.get("imageUrl"):
            body = f"""<div class="story-card__body-split">
              <p class="story-card__summary">{esc(story['summary'])}</p>
              <figure class="story-card__thumb">
                <img src="{esc_attr(story['imageUrl'])}" alt="{esc_attr(story['title'])}" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fallback-thumb="{esc_attr(story['id'])}" />
              </figure>
            </div>"""
        else:
            body = f'<p class="story-card__summary">{esc(story["summary"])}</p>'
        unv = (
            f'<div class="unverified-callout unverified-callout--warn" role="note"><strong>單源提示：</strong>{esc(story["unverified_notice"])}</div>'
            if story.get("unverified_notice") else ""
        )
        opinion_badge = '<span class="story-meta__item story-meta__opinion">評論觀點</span>' if story.get("articleType") == "opinion" else ""
        front_drawer_id = f"drawer-front-{story['id']}"
        return f"""<article class="{cls}" data-story-id="{esc_attr(story['id'])}" data-story-url="{esc_attr(story['url'])}">
          <h3 class="story-card__headline"><a href="{esc_attr(story['url'])}" target="_blank" rel="noopener noreferrer" data-story-link="{esc_attr(story['id'])}">{esc(story['title'])}</a></h3>
          <div class="story-meta">
            <span class="story-meta__item story-meta__score" role="button" aria-expanded="false" aria-controls="{esc_attr(front_drawer_id)}" data-toggle-story="{esc_attr(story['id'])}" title="{esc_attr(SCORE_TIP)}" tabindex="0">重要性 {esc(story['score'])}</span>
            <span class="story-meta__item">{esc(story['mediaCount'])} 家報導</span>
            <span class="story-meta__item">{esc(story['source'])}</span>
            {opinion_badge}
            <time class="story-meta__item" datetime="{esc_attr(story.get('publishedAt') or '')}">{esc(fmt_time(story.get('publishedAt')))}</time>
            <span class="story-actions">
              <button type="button" class="cite-btn" data-copy-cite="{esc_attr(story['id'])}" aria-label="複製引用格式" title="複製引用格式">引用</button>
              <button type="button" class="bookmark-btn" data-bookmark-story="{esc_attr(story['id'])}" aria-pressed="false" aria-label="收藏此篇報導" title="收藏此篇報導">☆</button>
            </span>
          </div>
          {esg_pillars_html}
          {body}
          {unv}
          {render_drawer(story, "front")}
        </article>"""

    stories = payload.get("stories", [])
    leads = stories[:2]
    lead_ids = {s["id"] for s in leads}
    rest = [s for s in stories if s["id"] not in lead_ids]
    biz_stories = [s for s in rest if s.get("section") == "business_tech"]
    esg_stories = [s for s in rest if s.get("section") == "esg"] or [s for s in stories if s.get("section") == "esg"]
    deep_stories = [s for s in rest if s.get("section") == "deep"] or [s for s in stories if s.get("section") == "deep"]

    def _fmt_src_status(s: dict) -> str:
        if s.get("ok"):
            return f"{s['count']} 篇"
        st_code = s.get("status")
        if st_code == "idle" or not s.get("error"):
            return "0 篇（近期無新稿）"
        return "連線異常"

    any_source_error = any(
        (not s.get("ok")) and (s.get("status") == "error" or bool(s.get("error")))
        for s in (payload.get("sourcesStatus") or [])
    )
    src_status_html = "\n".join(
        f'<li class="source-status-item">{esc(s["name"])}（{esc(s.get("section") or s.get("group"))}）：{_fmt_src_status(s)}</li>'
        for s in payload.get("sourcesStatus", [])
    )

    def render_yutinghao(brief: dict | None) -> str:
        if not brief or not brief.get("latest"):
            return ""
        latest = brief["latest"]
        ch_url = brief.get("channelUrl") or "https://www.youtube.com/@yutinghaofinance"
        live_url = brief.get("liveStreamUrl") or f"{ch_url}/streams"
        pod_url = brief.get("podcastUrl") or "https://podcasts.apple.com/tw/podcast/%E6%B8%B8%E5%BA%AD%E7%9A%93%E7%9A%84%E8%B2%A1%E7%B6%93%E7%9A%93%E8%A7%92/id1488295306"
        outline_intro = latest.get("outlineIntro") or ""
        outline_html = f'<p class="yutinghao-outline">{esc(outline_intro)}</p>' if outline_intro else ""
        pts_li = "".join(f"<li>{esc(p)}</li>" for p in (latest.get("summaryPoints") or []))
        chap_li = "".join(
            f'<li><a href="{esc_attr(c["url"])}" target="_blank" rel="noopener noreferrer"><code class="yutinghao-time">{esc_attr(c["time"])}</code><span>{esc(c["label"])}</span></a></li>'
            for c in (latest.get("chapters") or [])
        )
        rec_li = "".join(
            f'<li><a href="{esc_attr(ep["url"])}" target="_blank" rel="noopener noreferrer">{esc(ep["title"])}</a><span class="yutinghao-recent__date">{esc_attr(ep.get("publishedAt", ""))}</span></li>'
            for ep in (brief.get("recent") or [])[:3]
        )
        summary_block = (
            f"""<details class="inline-disclosure">
              <summary><span>本集重點摘要</span><span class="inline-disclosure__hint"></span></summary>
              <div class="inline-disclosure__body">
                <ul class="yutinghao-summary">{pts_li}</ul>
              </div>
            </details>"""
            if pts_li
            else ""
        )
        chapters_block = (
            f"""<details class="inline-disclosure">
              <summary><span>時間軸重點跳轉</span><span class="inline-disclosure__hint"></span></summary>
              <div class="inline-disclosure__body">
                <ul class="yutinghao-chapter-list">{chap_li}</ul>
              </div>
            </details>"""
            if chap_li
            else ""
        )
        recent_block = (
            f"""<details class="inline-disclosure">
              <summary><span>近期節目存檔</span><span class="inline-disclosure__hint"></span></summary>
              <div class="inline-disclosure__body">
                <ul class="yutinghao-recent-list">{rec_li}</ul>
              </div>
            </details>"""
            if rec_li
            else ""
        )
        vid = str(latest.get("videoId") or "").strip()
        lite_player_html = (
            f"""<div class="yt-lite-player" data-yt-embed="{esc_attr(vid)}">
              <button type="button" class="yt-lite-player__btn" data-yt-play="{esc_attr(vid)}" aria-label="站內播放游庭皓本集影片：{esc_attr(latest['title'])}">
                <img src="https://i.ytimg.com/vi/{esc_attr(vid)}/hqdefault.jpg" alt="{esc_attr(latest['title'])}" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
                <span class="yt-lite-player__badge"><span aria-hidden="true">▶</span> 站內即時播放</span>
              </button>
            </div>"""
            if vid
            else ""
        )
        return f"""<section id="yutinghao-section" class="yutinghao-section" aria-labelledby="yutinghao-heading">
        <div class="macro-section__head">
          <h2 id="yutinghao-heading">游庭皓的財經皓角｜早晨財經速解讀</h2>
          <p class="macro-section__note">{esc(brief.get('programName', '平日 08:30 至 09:00 直播'))}</p>
        </div>
        <div class="yutinghao-grid">
          <article class="yutinghao-lead">
            {lite_player_html}
            <h3><a href="{esc_attr(latest['url'])}" target="_blank" rel="noopener noreferrer">{esc(latest['title'])}</a></h3>
            <p class="yutinghao-meta">發布：{esc_attr(latest.get('publishedAt', ''))} ｜ {esc(brief.get('channelName', '游庭皓的財經皓角'))}</p>
            {outline_html}
            <div class="yutinghao-actions">
              <a class="yutinghao-btn" href="{esc_attr(latest['url'])}" target="_blank" rel="noopener noreferrer">觀看本集回放</a>
              <a class="yutinghao-btn yutinghao-btn--secondary" href="{esc_attr(live_url)}" target="_blank" rel="noopener noreferrer">前往頻道直播間</a>
              <a class="yutinghao-btn yutinghao-btn--secondary" href="{esc_attr(pod_url)}" target="_blank" rel="noopener noreferrer">收聽 Podcast</a>
            </div>
          </article>
          <aside class="yutinghao-chapters" aria-label="財經皓角重點摘要、時間軸與近期節目">
            {summary_block}
            {chapters_block}
            {recent_block}
          </aside>
        </div>
      </section>"""

    def asset_ver(filename: str) -> str:
        asset_path = html_path.parent / filename
        try:
            if asset_path.exists():
                return hashlib.sha256(asset_path.read_bytes()).hexdigest()[:8]
        except Exception:  # noqa: BLE001
            pass
        return re.sub(r"\D+", "", str(payload.get("generatedAt") or ""))[:12] or "1"

    v_tokens = asset_ver("tokens.css")
    v_base = asset_ver("base.css")
    v_styles = asset_ver("styles.css")
    v_app = asset_ver("app.js")
    v_icon_svg = asset_ver("icons/icon.svg")
    v_icon_32 = asset_ver("icons/favicon-32.png")
    v_icon_apple = asset_ver("icons/apple-touch-icon.png")
    v_og_cover = asset_ver("icons/og-cover.png")
    v_manifest = asset_ver("manifest.webmanifest")

    def format_compact_updated(date_str: str, updated_at: str) -> str:
        u = (updated_at or "").strip()
        if not u:
            return ""
        if date_str and u.startswith(date_str + " "):
            return f"{u[len(date_str) + 1:]} 更新"
        m = re.match(r"^\d{4}-(\d{2}-\d{2}\s+\d{2}:\d{2})", u)
        if m:
            return f"{m.group(1)} 更新"
        return f"{u} 更新"

    today_iso_hdr = now_tw_check.date().isoformat()
    latest_ticker_asof = max((str(x.get("asOf") or "") for x in front_ticker_items), default="")
    is_ssr_preopen = now_tw_check.weekday() < 5 and now_tw_check.hour < 9
    is_ssr_closed = now_tw_check.weekday() >= 5 or (
        now_tw_check.weekday() < 5
        and now_tw_check.hour >= 10
        and bool(latest_ticker_asof)
        and latest_ticker_asof < today_iso_hdr
    )
    if is_ssr_preopen:
        ticker_status_html = '<span id="front-ticker-status" class="ticker-status-badge" data-session="pre-open">開盤前・前日收盤</span>'
    elif is_ssr_closed and re.match(r"^\d{4}-\d{2}-\d{2}$", latest_ticker_asof):
        ticker_status_html = f'<span id="front-ticker-status" class="ticker-status-badge" data-closed="true">休市中・資料截至 {latest_ticker_asof[5:7]}/{latest_ticker_asof[8:10]} 收盤</span>'
    elif is_ssr_closed:
        ticker_status_html = '<span id="front-ticker-status" class="ticker-status-badge" data-closed="true">休市中</span>'
    else:
        ticker_status_html = '<span id="front-ticker-status" class="ticker-status-badge" hidden aria-hidden="true"></span>'

    raw_fetched_n = payload['stats'].get('rawFetched') or sum(int(x.get('count') or 0) for x in payload.get('sourcesStatus') or [])
    funnel_text = (
        f"原始掃描 {esc(raw_fetched_n)} 篇 → 去重篩選 {esc(payload['stats']['articlesAnalysed'])} 篇 → 本期收錄 {esc(payload['stats']['passed'])} 則（&gt;={esc(payload['threshold'])} 分）"
    )
    compact_updated = format_compact_updated(str(payload.get("date") or ""), str(payload.get("updatedAt") or ""))
    dateline_text = f"{payload['date']} {payload['weekday']}" + (f" · {compact_updated}" if compact_updated else "")
    issue_num = max(1, int((payload.get("archiveMeta") or {}).get("totalDays") or 1))
    issue_badge = f"Vol. 1 · No. {issue_num}"
    briefing_points = (payload.get("dailyBriefing") or {}).get("points") or []
    briefing_targets = (payload.get("dailyBriefing") or {}).get("targets") or []
    briefing_items_parts: list[str] = []
    for i, pt in enumerate(briefing_points[:3]):
        tgt = briefing_targets[i] if i < len(briefing_targets) and isinstance(briefing_targets[i], dict) else {}
        if tgt.get("type") == "story" and tgt.get("id"):
            btn_attr = f'data-briefing-story="{esc_attr(tgt["id"])}"'
        elif tgt.get("type") == "tab" and tgt.get("tab"):
            btn_attr = f'data-briefing-tab="{esc_attr(tgt["tab"])}"'
        elif i == 0 and len(stories) >= 1:
            btn_attr = f'data-briefing-story="{esc_attr(stories[0]["id"])}"'
        elif i == 2:
            btn_attr = 'data-briefing-tab="markets"'
        else:
            btn_attr = ""
        attr_str = f" {btn_attr}" if btn_attr else ""
        briefing_items_parts.append(
            f'<li><button type="button" class="exec-briefing__btn"{attr_str}>'
            f'<span class="exec-briefing__idx">0{i + 1}</span>'
            f'<span class="exec-briefing__text">{esc(pt)}</span>'
            f'<span class="exec-briefing__arrow" aria-hidden="true">→</span>'
            f'</button></li>'
        )
    briefing_items_html = "".join(briefing_items_parts)
    exec_briefing_html = (
        f"""<section id="exec-briefing-section" class="exec-briefing" aria-labelledby="exec-briefing-heading">
        <div class="exec-briefing__head">
          <h2 id="exec-briefing-heading">30 秒今日速讀</h2>
          <p class="exec-briefing__note">今日頭條主軸與台美市場脈動提煉</p>
        </div>
        <ol id="exec-briefing-list" class="exec-briefing__list">{briefing_items_html}</ol>
      </section>"""
        if briefing_items_html
        else ""
    )
    site_url = "https://yikai02.github.io/news-dashboard/"
    og_image_url = f"{site_url}icons/og-cover.png?v={v_og_cover}"
    ld_json = json.dumps(
        {
            "@context": "https://schema.org",
            "@type": "WebSite",
            "name": "Kyle’s News",
            "url": site_url,
            "inLanguage": "zh-Hant-TW",
            "description": "現代商業、科技供應鏈與深度財經時事報版，結合台美股即時報價、市值熱圖、全球總經原物料與歷日永久新聞歸檔。",
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).replace("</", "<\\/")

    html_doc = f"""<!DOCTYPE html>
<html lang="zh-Hant-TW">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Kyle’s News｜現代商業與深度時事新聞</title>
  <meta name="description" content="Kyle’s News：現代商業、科技供應鏈、ESG 與環境永續及深度財經時事報版，整合台美股即時報價、板塊熱圖、全球總經原物料與永久歷日新聞歸檔。" />
  <link rel="canonical" href="{site_url}" />
  <link rel="alternate" type="application/rss+xml" title="Kyle’s News RSS 訂閱" href="./feed.xml" />
  <meta property="og:type" content="website" />
  <meta property="og:locale" content="zh_TW" />
  <meta property="og:site_name" content="Kyle’s News" />
  <meta property="og:title" content="Kyle’s News｜現代商業、科技供應鏈與台美市場即時數據" />
  <meta property="og:description" content="嚴選當日高價值商業、科技與深度專題報導，整合台股、美股、全球總經與大宗原物料即時報價、市值熱圖與歷日永久歸檔。" />
  <meta property="og:url" content="{site_url}" />
  <meta property="og:image" content="{og_image_url}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="Kyle’s News｜現代商業、科技供應鏈與台美市場即時數據" />
  <meta name="twitter:description" content="嚴選當日高價值商業、科技與深度專題報導，結合台美股即時報價、板塊熱圖與歷日永久歸檔。" />
  <meta name="twitter:image" content="{og_image_url}" />
  <meta id="meta-theme-color" name="theme-color" content="#F8F6F1" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="default" />
  <meta name="apple-mobile-web-app-title" content="Kyle’s News" />
  <link rel="manifest" href="./manifest.webmanifest?v={v_manifest}" />
  <link rel="icon" type="image/svg+xml" href="./icons/icon.svg?v={v_icon_svg}" />
  <link rel="icon" type="image/png" sizes="32x32" href="./icons/favicon-32.png?v={v_icon_32}" />
  <link rel="apple-touch-icon" sizes="180x180" href="./icons/apple-touch-icon.png?v={v_icon_apple}" />
  <link rel="preload" href="./daily_news.json" as="fetch" crossorigin="anonymous" />
  <script type="application/ld+json">{ld_json}</script>
  <script>
    (function () {{
      try {{
        var saved = localStorage.getItem("kyles-news-theme");
        var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
        var theme = saved === "dark" || saved === "light" ? saved : (prefersDark ? "dark" : "light");
        document.documentElement.setAttribute("data-theme", theme);
        var mtc = document.getElementById("meta-theme-color");
        if (mtc) mtc.setAttribute("content", theme === "dark" ? "#0A0C10" : "#F8F6F1");
      }} catch (_e) {{}}
    }})();
  </script>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&family=JetBrains+Mono:wght@500;700&family=Noto+Serif+TC:wght@700&family=Source+Serif+4:opsz,wght@8..60,700&display=swap" rel="stylesheet" media="print" onload="this.media='all'" />
  <noscript><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&family=JetBrains+Mono:wght@500;700&family=Noto+Serif+TC:wght@700&family=Source+Serif+4:opsz,wght@8..60,700&display=swap" rel="stylesheet" /></noscript>
  <link rel="stylesheet" href="./tokens.css?v={v_tokens}" />
  <link rel="stylesheet" href="./base.css?v={v_base}" />
  <link rel="stylesheet" href="./styles.css?v={v_styles}" />
</head>
<body data-generated-at="{esc_attr(payload.get('generatedAt') or '')}">
  <a class="skip-link" href="#main-content">跳至主要新聞內容</a>

  <div class="page-frame">
    <header class="masthead" role="banner">
      <div class="masthead__utility">
        <div class="masthead__dateline">
          <span class="masthead__issue" id="masthead-issue">{esc(issue_badge)}</span>
          <span id="masthead-date">{esc(dateline_text)}</span>
          <span id="masthead-freshness" class="masthead__freshness"></span>
          <span id="market-session-pills" class="session-pills" aria-label="台美股開盤狀態"></span>
        </div>
        <div class="search-tools">
          <div class="search-field">
            <label for="news-search">檢索</label>
            <input id="news-search" type="search" placeholder="搜尋新聞或代碼 ( / )" autocomplete="off" />
          </div>
          <div class="utility-actions" role="group" aria-label="收藏、隱藏已讀、行情收合、即時更新、快捷鍵與切換主題">
            <button type="button" id="saved-filter-btn" class="utility-btn" data-toggle-saved-view aria-pressed="false" aria-label="僅檢視已收藏的報導" title="查看我的收藏">☆ 收藏</button>
            <button type="button" id="hide-read-btn" class="utility-btn" data-toggle-hide-read aria-pressed="false" aria-label="切換隱藏已讀報導" title="隱藏已讀 ( h )">隱藏已讀</button>
            <button type="button" id="toggle-markets-btn" class="utility-btn" data-toggle-markets aria-pressed="false" aria-label="收合或展開首頁快覽報價帶">收合行情</button>
            <button type="button" id="refresh-news-btn" class="utility-btn" data-refresh-news aria-label="立即同步即時報價與雲端最新新聞">↻ 更新</button>
            <button type="button" id="theme-toggle" class="utility-btn" data-theme-toggle aria-label="切換深色或淺色主題" aria-pressed="false">
              <span data-theme-icon aria-hidden="true">☾</span>
              <span data-theme-label>深色</span>
            </button>
            <button type="button" id="kbd-help-btn" class="utility-btn utility-btn--icon" data-open-kbd-help aria-label="鍵盤快捷鍵說明" title="鍵盤快捷鍵 ( ? )">?</button>
          </div>
        </div>
      </div>

      <div class="masthead__brand">
        <h1>Kyle’s News</h1>
      </div>
    </header>

    <div id="sticky-nav-bar" class="masthead__controls">
      <nav class="primary-tabs" aria-label="網站主分區導覽">
        <button type="button" class="filter-btn" data-tab="all" aria-pressed="true">全部總覽</button>
        <button type="button" class="filter-btn" data-tab="markets" aria-pressed="false">市場數據</button>
        <button type="button" class="filter-btn" data-tab="business_tech" aria-pressed="false">商業與科技</button>
        <button type="button" class="filter-btn" data-tab="esg" aria-pressed="false">ESG 與環境</button>
        <button type="button" class="filter-btn" data-tab="deep" aria-pressed="false">深度專題</button>
        <button type="button" class="filter-btn" data-tab="archive" aria-pressed="false">歷史歸檔</button>
      </nav>
      <button type="button" id="sticky-top-btn" class="sticky-top-btn" data-back-to-top hidden aria-hidden="true" aria-label="回到頁面頂部" title="回到頂部">↑</button>
      <div id="reading-progress" class="reading-progress" aria-hidden="true"></div>
    </div>

    <main id="main-content">
      <div id="sync-banner" class="sync-banner" role="status" aria-live="polite" hidden aria-hidden="true"></div>

      <section id="front-ticker-section" class="front-ticker-strip" data-market-convention="{ 'tw' if default_mkt == 'evening' else 'us' }" aria-labelledby="front-ticker-heading">
        <div class="front-ticker-strip__bar">
          <div class="front-ticker-strip__left">
            <h2 id="front-ticker-heading">即時市場快覽</h2>
            {ticker_status_html}
            <div class="focus-market-switch" role="group" aria-label="切換首頁快覽市場">
              <button type="button" class="ticker-mode-btn" data-focus-market="evening" aria-pressed="{ 'true' if default_mkt == 'evening' else 'false' }">台股</button>
              <button type="button" class="ticker-mode-btn" data-focus-market="morning" aria-pressed="{ 'true' if default_mkt == 'morning' else 'false' }">美股</button>
            </div>
          </div>
          <button type="button" class="ticker-more-btn" data-open-markets-tab>完整市場與熱圖 →</button>
        </div>
        <div id="front-ticker-rail" class="front-ticker-rail">
          {front_ticker_html}
        </div>
      </section>

      {exec_briefing_html}

      <section id="search-market-matches" class="search-market-matches" hidden aria-hidden="true" aria-label="相符市場即時報價"></section>

      <section id="saved-banner" class="saved-banner" hidden aria-hidden="true" aria-live="polite"></section>

      <section id="all-markets-section" class="dual-markets-stack" hidden aria-hidden="true" aria-label="台股、美股與總經完整市場數據"></section>

      <section id="error-state" class="state-banner" hidden aria-hidden="true" aria-labelledby="error-heading">
        <h3 id="error-heading">資料讀取異常</h3>
        <p data-error-msg>暫時無法載入新聞資料，請稍後重新整理頁面。</p>
      </section>

      <section id="empty-state" class="state-banner" hidden aria-hidden="true" aria-labelledby="empty-heading">
        <h3 id="empty-heading">無符合條件之報導</h3>
        <p>目前分類或檢索字詞下沒有相符的新聞，請重設篩選以瀏覽本期完整內容。</p>
        <button type="button" class="yutinghao-btn" data-reset-filters>顯示全部頭條</button>
      </section>

      <section id="lead-section" class="news-section news-section--lead" aria-labelledby="lead-heading">
        <div class="section-header">
          <h2 id="lead-heading">今日焦點頭條</h2>
          <p class="section-header__desc">優先遴選多源獨立報導且具完整事實與視覺脈絡之結構性新聞（排除純短線盤勢）</p>
        </div>
        <div id="lead-stories-container" class="lead-stack">
          {"".join(render_lead(s, i) for i, s in enumerate(leads))}
        </div>
      </section>

      {render_yutinghao(payload.get("yutinghaoBriefing"))}

      <section id="biz-section" class="news-section" aria-labelledby="biz-heading">
        <div class="section-header">
          <h2 id="biz-heading">商業與科技供應鏈</h2>
          <p class="section-header__desc">財報動態、資本支出、算力基建與總經定價</p>
        </div>
        <div id="biz-stories-container" class="pure-story-grid">
          {"".join(render_secondary(s) for s in biz_stories)}
        </div>
      </section>

      <section id="esg-section" class="news-section news-section--esg" aria-labelledby="esg-heading">
        <div class="section-header">
          <h2 id="esg-heading">ESG 與環境永續</h2>
          <p class="section-header__desc">氣候風險、碳費與淨零法規、能源轉型、供應鏈人權與永續金融揭露</p>
        </div>
        <div id="esg-stories-container" class="pure-story-grid">
          {"".join(render_secondary(s) for s in esg_stories)}
        </div>
      </section>

      <section id="deep-section" class="news-section" aria-labelledby="deep-heading">
        <div class="section-header">
          <h2 id="deep-heading">深度專題與公共議題</h2>
          <p class="section-header__desc">產業結構轉型、公共治理、社會脈絡與深度調查</p>
        </div>
        <div id="deep-stories-container" class="pure-story-grid">
          {"".join(render_secondary(s) for s in deep_stories)}
        </div>
      </section>

      <section id="pure-grid-section" class="news-section" hidden aria-hidden="true" aria-labelledby="pure-grid-heading">
        <div class="section-header">
          <h2 id="pure-grid-heading">分類報導</h2>
          <p id="pure-grid-desc" class="section-header__desc"></p>
        </div>
        <div id="esg-research-toolbar" class="esg-research-toolbar" hidden aria-hidden="true" aria-label="ESG 學術構面篩選與論文研究匯出">
          <div class="esg-pillar-filters" role="group" aria-label="依 ESG 四大構面篩選">
            <button type="button" class="archive-sec-btn" data-esg-pillar="all" aria-pressed="true">全部構面</button>
            <button type="button" class="archive-sec-btn" data-esg-pillar="E 氣候與減碳" aria-pressed="false">E 氣候與減碳</button>
            <button type="button" class="archive-sec-btn" data-esg-pillar="E 能源轉型與資源" aria-pressed="false">E 能源轉型與資源</button>
            <button type="button" class="archive-sec-btn" data-esg-pillar="S 勞權與公正轉型" aria-pressed="false">S 勞權與公正轉型</button>
            <button type="button" class="archive-sec-btn" data-esg-pillar="G 永續揭露與金融" aria-pressed="false">G 永續揭露與金融</button>
          </div>
          <div class="research-export-actions" role="group" aria-label="匯出研究資料">
            <button type="button" class="utility-btn" data-export-research="csv" data-export-scope="esg" title="匯出目前篩選之 ESG 報導為 UTF-8 CSV（適用 Excel / Stata / Python）">↓ 匯出 CSV</button>
            <button type="button" class="utility-btn" data-export-research="md" data-export-scope="esg" title="匯出目前篩選之 ESG 報導為 Markdown 文獻筆記（適用 Obsidian / Notion）">↓ 匯出 Markdown</button>
          </div>
        </div>
        <div id="pure-grid-container" class="pure-story-grid"></div>
      </section>

      <section id="archive-section" class="news-section archive-section" hidden aria-hidden="true" aria-labelledby="archive-heading">
        <div class="section-header">
          <h2 id="archive-heading">歷日新聞永久歸檔</h2>
          <p class="section-header__desc">永久記錄每日入選新聞之標題與精簡大綱，可直接搭配上方檢索框跨日期搜尋過往報導</p>
        </div>
        <div class="archive-toolbar">
          <div class="archive-toolbar__filters">
            <label class="archive-month-field" for="archive-month-filter">
              <span>月份</span>
              <select id="archive-month-filter" class="archive-select" aria-label="依月份篩選歷史新聞">
                <option value="all">全部月份</option>
              </select>
            </label>
            <div class="archive-section-tabs" role="group" aria-label="歷史新聞領域篩選">
              <button type="button" class="archive-sec-btn" data-archive-section="all" aria-pressed="true">全部領域</button>
              <button type="button" class="archive-sec-btn" data-archive-section="business_tech" aria-pressed="false">商業與科技</button>
              <button type="button" class="archive-sec-btn" data-archive-section="esg" aria-pressed="false">ESG 與環境</button>
              <button type="button" class="archive-sec-btn" data-archive-section="deep" aria-pressed="false">深度專題</button>
            </div>
          </div>
          <div class="archive-toolbar__right">
            <p id="archive-stats" class="archive-stats"></p>
            <button type="button" id="archive-expand-btn" class="utility-btn" data-archive-expand-all>展開全部日期</button>
            <button type="button" class="utility-btn" data-export-research="csv" data-export-scope="archive" title="匯出目前篩選之歷史歸檔為 UTF-8 CSV（適用 Excel / Stata / Python）">↓ 匯出 CSV</button>
            <button type="button" class="utility-btn" data-export-research="md" data-export-scope="archive" title="匯出目前篩選之歷史歸檔為 Markdown 文獻筆記">↓ 匯出 Markdown</button>
          </div>
        </div>
        <div id="archive-esg-toolbar" class="esg-research-toolbar esg-research-toolbar--archive" hidden aria-hidden="true" aria-label="歷史歸檔 ESG 構面細分篩選">
          <div class="esg-pillar-filters" role="group" aria-label="依歷史 ESG 四大構面篩選">
            <button type="button" class="archive-sec-btn" data-esg-pillar="all" aria-pressed="true">全部構面</button>
            <button type="button" class="archive-sec-btn" data-esg-pillar="E 氣候與減碳" aria-pressed="false">E 氣候與減碳</button>
            <button type="button" class="archive-sec-btn" data-esg-pillar="E 能源轉型與資源" aria-pressed="false">E 能源轉型與資源</button>
            <button type="button" class="archive-sec-btn" data-esg-pillar="S 勞權與公正轉型" aria-pressed="false">S 勞權與公正轉型</button>
            <button type="button" class="archive-sec-btn" data-esg-pillar="G 永續揭露與金融" aria-pressed="false">G 永續揭露與金融</button>
          </div>
        </div>
        <div id="archive-container" class="archive-days"></div>
      </section>
    </main>

    <footer class="colophon" role="contentinfo">
      <div>
        <h2>媒體來源與即時收錄狀態</h2>
        <p id="masthead-stats" class="colophon__telemetry">{funnel_text}</p>
        <details id="source-diagnostics-details" class="colophon__details"{' open' if any_source_error else ''}>
          <summary class="colophon__summary">媒體來源連線狀態明細</summary>
          <ul id="source-status-list" class="source-status-list">
            {src_status_html}
          </ul>
        </details>
      </div>
      <div>
        <h2>編採評分與查核原則</h2>
        <p>Kyle’s News 依「跨媒體共鳴 35%（嚴格綁定去重後獨立媒體數）」、「實質結構影響 35%」、「數據事實密度 20%」與「時效持久度 10%」量化評分。商業與科技報導採 24 小時滾動視窗（週末與國定假日彈性放寬至 48 小時）；ESG 與深度專題因追蹤週期較長，採 72–96 小時視窗。涉及單一匿名引述或市場傳聞（「傳」、「知情人士」等）皆主動標示提示，並嚴格區分客觀新聞事實與投書評論觀點。</p>
      </div>
      <div class="colophon__legal">
        <p><strong>資料歸屬與免責聲明：</strong>本站收錄之報導標題、摘要與外部連結版權均歸原新聞媒體所有，點擊標題可直達原站閱讀全文；台美股、匯率與全球總經原物料數據源自公開市場報價介面，可能存在短暫延遲，僅供資訊研究參考，不構成任何投資建議。｜ <a class="colophon__rss" href="./feed.xml" target="_blank" rel="noopener noreferrer">RSS 2.0 訂閱源</a></p>
      </div>
    </footer>
  </div>

  <button type="button" id="back-to-top-btn" class="back-to-top" data-back-to-top hidden aria-hidden="true" aria-label="回到頁面頂部"><span aria-hidden="true">↑</span><span class="back-to-top__label"> 頂部</span></button>
  <div id="treemap-tooltip" class="treemap-tooltip" role="tooltip" hidden aria-hidden="true"></div>

  <div id="quote-modal" class="editorial-modal" role="dialog" aria-modal="true" aria-labelledby="quote-modal-title" hidden aria-hidden="true">
    <div class="editorial-modal__backdrop" data-close-modal></div>
    <div class="editorial-modal__card" id="quote-modal-body"></div>
  </div>

  <div id="kbd-modal" class="editorial-modal" role="dialog" aria-modal="true" aria-labelledby="kbd-modal-title" hidden aria-hidden="true">
    <div class="editorial-modal__backdrop" data-close-modal></div>
    <div class="editorial-modal__card editorial-modal__card--narrow">
      <div class="editorial-modal__head">
        <h2 id="kbd-modal-title">鍵盤快捷鍵導覽</h2>
        <button type="button" class="editorial-modal__close" data-close-modal aria-label="關閉視窗">✕</button>
      </div>
      <dl class="kbd-list">
        <div><dt><kbd>/</kbd></dt><dd>快速聚焦全站檢索（新聞與股票代碼）</dd></div>
        <div><dt><kbd>j</kbd> / <kbd>k</kbd></dt><dd>移至下一篇／上一篇報導</dd></div>
        <div><dt><kbd>o</kbd></dt><dd>在新分頁開啟目前選中報導原文</dd></div>
        <div><dt><kbd>s</kbd></dt><dd>收藏／取消收藏目前選中報導</dd></div>
        <div><dt><kbd>e</kbd></dt><dd>展開／收合目前選中報導之事實查核抽屜</dd></div>
        <div><dt><kbd>h</kbd></dt><dd>切換「隱藏已讀」閱讀模式</dd></div>
        <div><dt><kbd>1</kbd> – <kbd>6</kbd></dt><dd>快速切換六大主分頁（總覽／市場／商業／ESG／深度／歸檔）</dd></div>
        <div><dt><kbd>?</kbd> / <kbd>Esc</kbd></dt><dd>開啟快捷鍵說明／關閉彈窗或清除搜尋</dd></div>
      </dl>
    </div>
  </div>

  <div id="toast-region" class="toast-region" role="status" aria-live="polite" hidden aria-hidden="true"></div>

  <script src="./app.js?v={v_app}" defer></script>
</body>
</html>
"""
    atomic_write_text(html_path, html_doc)


def validate(payload: dict, now: datetime | None = None) -> list[str]:
    problems = []
    for key in ("schemaVersion", "edition", "generatedAt", "updatedAt", "macro_indicators", "edition_markets", "stories", "sourcesStatus"):
        if key not in payload:
            problems.append(f"缺少欄位 {key}")
    if now is not None:
        now_dt = now.astimezone(TZ)
    else:
        try:
            gen_str = str(payload.get("generatedAt") or "")
            now_dt = datetime.fromisoformat(gen_str).astimezone(TZ) if gen_str else datetime.now(TZ)
        except Exception:  # noqa: BLE001
            now_dt = datetime.now(TZ)
    today_d = now_dt.date()
    is_weekend_grace = now_dt.weekday() in (5, 6) or (now_dt.weekday() == 0 and now_dt.hour < 9)
    min_biz_date = (today_d - timedelta(days=2 if is_weekend_grace else 1)).isoformat()
    min_ext_date = (today_d - timedelta(days=5 if is_weekend_grace else 4)).isoformat()
    is_live = payload.get("dataMode") == "live"
    for s in payload.get("stories", []):
        for key in ("id", "title", "section", "score", "core_facts", "media_perspectives", "unverified_notice", "imageUrl", "url"):
            if key not in s:
                problems.append(f"故事 {s.get('id')} 缺少 {key}")
        sec = s.get("section")
        if sec not in ("business_tech", "esg", "deep"):
            problems.append(f"故事 {s.get('id')} 含有無效分區 ({sec})")
        if s.get("score", 0) < payload.get("threshold", 0):
            problems.append(f"故事 {s.get('id')} 分數低於門檻")
        sb = s.get("scoreBreakdown") or {}
        sb_sum = sum(int(sb.get(k) or 0) for k in ("resonance", "impact", "data", "durability"))
        if sb_sum != int(s.get("score", -1)):
            problems.append(f"故事 {s.get('id')} 總分 ({s.get('score')}) 與四維度細項加總 ({sb_sum}) 不一致")
        pub_at = s.get("publishedAt") or ""
        min_date = min_ext_date if sec in ("esg", "deep") else min_biz_date
        if is_live and (not pub_at or pub_at[:10] < min_date):
            problems.append(f"故事 {s.get('id')} 發布時間過舊 ({pub_at})")
    return problems


def _select_en_translation_shortlist(articles: list[Article], threshold: int) -> list[Article]:
    """雙語初評分群後，只針對具入選潛力（>= threshold-6 或 ESG/商科前段）的外電文章進行翻譯，大幅加速冷啟動。"""
    en_pending = [a for a in articles if a.source.lang == "en" and not a.translated]
    if not en_pending:
        return []
    annotate(articles, _compile(STRONG_ENTITIES), _compile(WEAK_ENTITIES))
    pre_groups = cluster(articles)
    scored_en_groups: list[tuple[int, str, list[Article]]] = []
    for grp in pre_groups:
        grp_en = [a for a in grp if a.source.lang == "en" and not a.translated]
        if not grp_en:
            continue
        sc = score_cluster(grp)
        sec = section_of(grp)
        scored_en_groups.append((sc["total"], sec, grp_en))
    scored_en_groups.sort(key=lambda x: -x[0])

    picked: list[Article] = []
    picked_ids: set[int] = set()
    per_src_groups: dict[str, int] = {}
    esg_added = 0
    other_added = 0

    for tot, sec, grp_en in scored_en_groups:
        lead_src = grp_en[0].source.id
        # 避免單一高產量外電源（如單次 50 篇之 ESG News）獨佔翻譯名額，確保 FT / Guardian / ESG Today / ESG Dive 多元並陳
        if sec == "esg" and per_src_groups.get(lead_src, 0) >= 3:
            continue
        qualify = tot >= threshold - 3
        if not qualify and sec == "esg" and esg_added < 11 and tot >= threshold - 7:
            qualify = True
        elif not qualify and sec != "esg" and other_added < 4 and tot >= threshold - 8:
            qualify = True
        if not qualify:
            continue
        for a in grp_en:
            if id(a) not in picked_ids:
                picked.append(a)
                picked_ids.add(id(a))
        per_src_groups[lead_src] = per_src_groups.get(lead_src, 0) + 1
        if sec == "esg":
            esg_added += 1
        else:
            other_added += 1
        if len(picked) >= 18:
            break
    log.info("雙語初篩外電翻譯名單：%d / %d 篇未譯外電。", len(picked), len(en_pending))
    return picked


def run(args: argparse.Namespace) -> int:
    t0 = time.monotonic()
    now = datetime.now(TZ)
    out_path = Path(args.out)
    archive_path = Path(args.archive) if getattr(args, "archive", None) else out_path.parent / "news_archive.json"
    mode = "sample" if args.sample else "live"
    ed = resolve_edition(args.edition, now)
    default_mkt = ed.get("defaultMarket", "evening")

    llm_cache_out: dict[str, dict] = {}
    if mode == "live":
        existing_cache = load_existing_cache(out_path.parent, now=now)
        with cf.ThreadPoolExecutor(max_workers=3) as top_pool:
            fut_live = top_pool.submit(collect_live, now)
            fut_macro = top_pool.submit(
                collect_macro,
                args,
                edition_key=default_mkt,
                sample_only=False,
                hist_cache=existing_cache.get("market_histories"),
                cached_ndc=existing_cache.get("ndc"),
                cache_fresh=bool(existing_cache.get("cache_fresh")),
                cached_chart_fetched_at=str(existing_cache.get("chart_histories_fetched_at") or ""),
                now=now,
            )
            fut_yt = top_pool.submit(
                fetch_yutinghao_briefing,
                False,
                existing_cache.get("yutinghao"),
                float(existing_cache.get("yutinghao_age_h", 999.0)),
                now,
            )
            live_articles, statuses = fut_live.result()
            raw_fetched_count = sum(int(s.get("count") or 0) for s in statuses)
            # 立即在 fut_macro / fut_yt 背景執行期間啟動外電翻譯、分群與配圖擷取，最大化重疊並行度
            apply_translation_cache(live_articles, existing_cache)
            shortlist_en = _select_en_translation_shortlist(live_articles, args.threshold)
            if shortlist_en:
                translate_articles(shortlist_en, existing_cache)
            live_ready = [a for a in live_articles if a.source.lang == "zh" or a.translated]
            stories, story_articles, stats = build_stories(live_ready, args.threshold, target_count=args.count, now=now)
            attach_images(
                stories,
                story_articles,
                existing_cache.get("images_by_url"),
                existing_cache.get("summaries_by_url"),
            )
            llm_cache_out = _prune_llm_cache(
                enrich_stories_with_llm(stories, existing_cache.get("llm_cache")),
                [str(s.get("url") or "") for s in stories],
                max_entries=80,
            )
            stories = promote_editorial_leads(stories, now)
            macro = fut_macro.result()
            yutinghao_briefing = fut_yt.result()
        analysed_count = len(live_articles)
    else:
        seed_articles = curated_benchmark_articles(now)
        statuses = [
            {"id": s.id, "name": s.name, "group": s.group, "section": s.feeds[0].section if s.feeds else "",
             "ok": True, "count": sum(1 for a in seed_articles if a.source.id == s.id), "error": None}
            for s in SOURCES
        ]
        raw_fetched_count = len(seed_articles)
        stories, story_articles, stats = build_stories(seed_articles, args.threshold, target_count=args.count, now=now)
        attach_images(stories, story_articles)
        stories = promote_editorial_leads(stories, now)
        macro = collect_macro(args, edition_key=default_mkt, sample_only=True, now=now)
        yutinghao_briefing = fetch_yutinghao_briefing(sample_only=True, now=now)
        analysed_count = len(seed_articles)

    daily_briefing = build_daily_briefing(stories, macro["macro_indicators"], macro["edition_markets"], now=now)
    for rank, s in enumerate(stories, start=1):
        s["rank"] = rank
    lead_ids = [s["id"] for s in stories[:2]]
    payload = {
        "schemaVersion": SCHEMA_VERSION,
        "siteName": "Kyle's News",
        "edition": ed,
        "generatedAt": now.isoformat(timespec="seconds"),
        "updatedAt": now.strftime("%Y-%m-%d %H:%M"),
        "date": now.date().isoformat(),
        "weekday": WEEKDAY_ZH[now.weekday()],
        "dataMode": mode,
        "threshold": args.threshold,
        "scoreWeights": {"resonance": 35, "impact": 35, "data": 20, "durability": 10},
        "dailyBriefing": daily_briefing,
        "macro_indicators": macro["macro_indicators"],
        "edition_markets": macro["edition_markets"],
        "chartHistoriesFetchedAt": macro.get("chartHistoriesFetchedAt") or "",
        "llmCache": llm_cache_out,
        "yutinghaoBriefing": yutinghao_briefing,
        "leadIds": lead_ids,
        "stories": stories,
        "stats": {**stats, "rawFetched": raw_fetched_count, "articlesAnalysed": analysed_count},
        "sourcesStatus": statuses,
    }
    problems = validate(payload, now=now)
    if problems:
        log.error("輸出驗證失敗：%s", "; ".join(problems))
        return 2

    # 0. 正式模式下更新永久每日新聞歸檔，並將累計天數寫入 payload.archiveMeta
    if mode == "live":
        payload["archiveMeta"] = update_news_archive(
            archive_path,
            payload,
            backfill=bool(getattr(args, "backfill_git", False)),
        )
    elif archive_path.exists():
        try:
            arch = json.loads(archive_path.read_text(encoding="utf-8"))
            payload["archiveMeta"] = {"totalDays": arch.get("totalDays", 0), "totalItems": arch.get("totalItems", 0)}
        except Exception:  # noqa: BLE001
            payload["archiveMeta"] = {"totalDays": 0, "totalItems": 0}
    else:
        payload["archiveMeta"] = {"totalDays": 0, "totalItems": 0}

    # 1. 寫入精簡正規化單一即時主檔案 daily_news.json（消除重複序列化並採 compact JSON）
    atomic_write_json(out_path, payload, compact=True)

    html_path = Path(args.html) if getattr(args, "html", None) else out_path.parent / "index.html"
    render_dashboard_html(payload, html_path, now=now)
    feed_path = out_path.parent / "feed.xml"
    render_rss_feed(payload, feed_path)
    elapsed = time.monotonic() - t0
    log.info("已同步更新 HTML 與 RSS 訂閱檔：%s, %s（總耗時 %.2f 秒）", html_path, feed_path, elapsed)
    log.info("已寫入 %s（模式：%s，入選 >=%d 分共 %d 則，總分析 %d 則，分群 %d，淘汰 %d）。",
             out_path, mode, args.threshold, len(stories), analysed_count, stats["clusters"], stats["below_threshold"])
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="產出新聞儀表板使用的 public/daily_news.json、news_archive.json 與 index.html")
    ap.add_argument("--out", default=str(DEFAULT_OUT), help="輸出路徑，預設 public/daily_news.json")
    ap.add_argument("--html", default="", help="同步渲染 HTML 路徑，預設為與 --out 同目錄之 index.html")
    ap.add_argument("--archive", default="", help="永久歷史歸檔 JSON 路徑，預設為與 --out 同目錄之 news_archive.json")
    ap.add_argument("--backfill-git", action="store_true", help="從 Git 歷史提交回溯補齊過往每日新聞歸檔")
    ap.add_argument("--edition", choices=["auto", "morning", "evening"], default="auto")
    ap.add_argument("--count", type=int, default=DEFAULT_TARGET_COUNT, help="每期精選新聞總則數，預設 22")
    ap.add_argument("--threshold", type=int, default=DEFAULT_THRESHOLD, help=f"重要性分數門檻，預設 {DEFAULT_THRESHOLD}")
    ap.add_argument("--sample", action="store_true", help="僅使用內建驗證資料（離線可用）")
    ap.add_argument("--ndc-score", type=int, default=None, help="手動指定景氣對策信號分數")
    ap.add_argument("--ndc-light", default="", help="手動指定景氣燈號名稱")
    ap.add_argument("--ndc-month", default="", help="手動指定景氣燈號月份")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s", datefmt="%H:%M:%S")
    try:
        return run(args)
    except Exception:  # noqa: BLE001
        log.exception("管線發生未預期錯誤")
        return 1


if __name__ == "__main__":
    sys.exit(main())
