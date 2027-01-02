#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Comprehensive TDD unit test suite for scripts/fetch_news.py and scripts/notify.sh."""
from __future__ import annotations

import argparse
import io
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import fetch_news as fn  # noqa: E402


def _make_article(
    source_id: str,
    title: str,
    summary: str = "",
    url: str = "",
    published: datetime | None = None,
    title_orig: str | None = None,
    summary_orig: str | None = None,
    translated: bool = False,
    image: str | None = None,
) -> fn.Article:
    spec = fn.SOURCE_BY_ID[source_id]
    now = published or datetime(2027, 1, 2, 10, 0, tzinfo=fn.TZ)
    return fn.Article(
        source=spec,
        title=title,
        summary=summary,
        url=url or f"https://example.com/{source_id}/{abs(hash(title)) % 100000}",
        published=now,
        title_orig=title if title_orig is None else title_orig,
        summary_orig=summary if summary_orig is None else summary_orig,
        translated=translated,
        image=image,
    )


def _sample_payload(now: datetime | None = None, has_source_error: bool = False) -> dict:
    now = now or datetime(2027, 1, 2, 10, 0, tzinfo=fn.TZ)
    s1 = {
        "id": "slead0001",
        "section": "business_tech",
        "articleType": "news",
        "title": "台積電核准 1.34 兆元資本預算擴建先進封裝產能",
        "titleOriginal": None,
        "lang": "zh",
        "originRegion": "tw",
        "summary": "台積電董事會核准 1.34 兆元資本預算，鎖定 2 奈米製程與 CoWoS 先進封裝產能擴建，帶動設備供應鏈成長。",
        "source": "經濟日報",
        "url": "https://money.udn.com/money/story/5612/9870216",
        "publishedAt": now.isoformat(timespec="seconds"),
        "imageUrl": "https://img.example.com/lead1.jpg",
        "imageCredit": "經濟日報",
        "score": 92,
        "scoreBreakdown": {"resonance": 31, "impact": 33, "data": 18, "durability": 10},
        "mediaCount": 3,
        "impactCategories": ["財報與資本配置", "供應鏈與整併"],
        "esgDimensions": [],
        "isStrategicTopic": False,
        "core_facts": [
            {"text": "台積電核准 1.34 兆元資本預算投入先進製程與封裝。", "metric": "1.34兆元", "confirmed_by": ["經濟日報", "鉅亨網 Anue"]},
        ],
        "media_perspectives": [
            {"media": "經濟日報", "headline": "台積電核准資本預算", "angle": "資本預算與財報", "focus": "聚焦設備廠訂單。", "excerpt": "聚焦設備廠訂單。", "url": "https://money.udn.com/1", "lang": "zh"},
            {"media": "鉅亨網 Anue", "headline": "台積電先進封裝擴產", "angle": "產業與供應鏈", "focus": "聚焦產能配置。", "excerpt": "聚焦產能配置。", "url": "https://news.cnyes.com/1", "lang": "zh"},
        ],
        "unverified_notice": "",
        "sources": [
            {"media": "經濟日報", "url": "https://money.udn.com/money/story/5612/9870216", "headline": "台積電核准資本預算", "lang": "zh"},
        ],
    }
    s2 = {
        "id": "sesg00002",
        "section": "esg",
        "articleType": "news",
        "title": "歐盟 CBAM 碳關稅正式上路，台灣碳費每公噸 300 元同步接軌",
        "titleOriginal": None,
        "lang": "zh",
        "originRegion": "tw",
        "summary": "環境部碳費制度與歐盟 CBAM 碳定價同步啟動，國內排碳大戶提出 2030 年自主減量計畫以爭取優惠費率。",
        "source": "TechNews 綠能與減碳",
        "url": "https://technews.tw/2027/01/02/cbam-carbon-fee/",
        "publishedAt": now.isoformat(timespec="seconds"),
        "imageUrl": "https://img.example.com/lead2.jpg",
        "imageCredit": "TechNews 綠能與減碳",
        "score": 88,
        "scoreBreakdown": {"resonance": 25, "impact": 35, "data": 18, "durability": 10},
        "mediaCount": 2,
        "impactCategories": ["利率與法規政策", "公共治理與永續轉型"],
        "esgDimensions": ["E 氣候與減碳", "G 永續揭露與金融"],
        "isStrategicTopic": False,
        "core_facts": [
            {"text": "台灣碳費一般費率每公噸 300 元。", "metric": "300元", "confirmed_by": ["TechNews 綠能與減碳"]},
        ],
        "media_perspectives": [
            {"media": "TechNews 綠能與減碳", "headline": "歐盟 CBAM 碳關稅上路", "angle": "氣候與能源轉型", "focus": "聚焦減碳成本。", "excerpt": "聚焦減碳成本。", "url": "https://technews.tw/1", "lang": "zh"},
        ],
        "unverified_notice": "",
        "sources": [
            {"media": "TechNews 綠能與減碳", "url": "https://technews.tw/2027/01/02/cbam-carbon-fee/", "headline": "歐盟 CBAM 碳關稅上路", "lang": "zh"},
        ],
    }
    s3 = {
        "id": "ssec00003",
        "section": "esg",
        "articleType": "news",
        "title": "台灣離岸風電與 650MW 電網儲能案場加速併網支應 RE100",
        "titleOriginal": None,
        "lang": "zh",
        "originRegion": "tw",
        "summary": "因應資料中心綠電需求，台灣新增 650MW 電網級電池儲能系統與 1.2GW 離岸風電併網，降低棄電率。",
        "source": "環境資訊中心",
        "url": "https://e-info.org.tw/node/240001",
        "publishedAt": now.isoformat(timespec="seconds"),
        "imageUrl": "https://img.example.com/sec3.jpg",
        "imageCredit": "環境資訊中心",
        "score": 80,
        "scoreBreakdown": {"resonance": 15, "impact": 35, "data": 20, "durability": 10},
        "mediaCount": 1,
        "impactCategories": ["公共治理與永續轉型"],
        "esgDimensions": ["E 能源轉型與資源"],
        "isStrategicTopic": False,
        "core_facts": [
            {"text": "今年同步建置 650MW 電池儲能系統強化電網韌性。", "metric": "650mw", "confirmed_by": ["環境資訊中心"]},
        ],
        "media_perspectives": [
            {"media": "環境資訊中心", "headline": "台灣離岸風電與儲能併網", "angle": "氣候與能源轉型", "focus": "聚焦綠電併網。", "excerpt": "聚焦綠電併網。", "url": "https://e-info.org.tw/node/240001", "lang": "zh"},
        ],
        "unverified_notice": "",
        "sources": [
            {"media": "環境資訊中心", "url": "https://e-info.org.tw/node/240001", "headline": "台灣離岸風電與儲能併網", "lang": "zh"},
        ],
    }
    prev_day = (now.date() - timedelta(days=1)).isoformat()
    macro_indicators = [
        {"id": "us10y", "label": "US 10Y 殖利率", "symbol": "^TNX", "group": "macro", "market": "us", "unit": "%", "digits": 3, "value": 4.5, "change": 0.02, "changePct": 0.45, "asOf": prev_day, "history": [4.4, 4.5]},
        {"id": "dxy", "label": "美元指數 (DXY)", "symbol": "DX-Y.NYB", "group": "macro", "market": "us", "unit": "", "digits": 2, "value": 104.2, "change": 0.1, "changePct": 0.1, "asOf": prev_day, "history": [104.1, 104.2]},
        {"id": "gold", "label": "紐約黃金期貨", "symbol": "GC=F", "group": "macro", "market": "us", "unit": "美元", "digits": 2, "value": 2650.0, "change": 12.0, "changePct": 0.45, "asOf": prev_day, "history": [2638.0, 2650.0]},
    ]
    edition_markets = {
        "evening": {
            "edition": "evening",
            "title": "台股焦點行情",
            "convention": "tw",
            "items": [
                {"id": "twii", "label": "加權指數", "symbol": "^TWII", "group": "index", "market": "tw", "unit": "", "digits": 2, "value": 23100.0, "change": 120.0, "changePct": 0.52, "asOf": prev_day, "history": [22980.0, 23100.0]},
                {"id": "2330", "label": "台積電", "symbol": "2330.TW", "group": "stock", "market": "tw", "unit": "元", "digits": 0, "value": 1080.0, "change": 10.0, "changePct": 0.93, "asOf": prev_day, "history": [1070.0, 1080.0]},
            ],
        },
        "morning": {
            "edition": "morning",
            "title": "美股焦點行情",
            "convention": "us",
            "items": [
                {"id": "sp500", "label": "S&P 500", "symbol": "^GSPC", "group": "index", "market": "us", "unit": "", "digits": 2, "value": 6050.0, "change": 25.0, "changePct": 0.41, "asOf": prev_day, "history": [6025.0, 6050.0]},
            ],
        },
    }
    briefing = fn.build_daily_briefing([s1, s2, s3], macro_indicators, edition_markets, now=now)
    sources_status = [
        {"id": "udn", "name": "經濟日報", "group": "business", "section": "產業與科技", "ok": True, "status": "ok", "count": 10, "error": None},
        {"id": "esgdive", "name": "ESG Dive", "group": "esg", "section": "企業合規", "ok": False, "status": "error" if has_source_error else "idle", "count": 0, "error": "Timeout" if has_source_error else None},
    ]
    return {
        "schemaVersion": 1,
        "siteName": "Kyle's News",
        "edition": {"key": "live", "label": "即時更新", "name": "即時版", "defaultMarket": "evening"},
        "generatedAt": now.isoformat(timespec="seconds"),
        "updatedAt": now.strftime("%Y-%m-%d %H:%M"),
        "date": now.date().isoformat(),
        "weekday": fn.WEEKDAY_ZH[now.weekday()],
        "dataMode": "live",
        "threshold": 66,
        "dailyBriefing": briefing,
        "macro_indicators": macro_indicators,
        "edition_markets": edition_markets,
        "yutinghaoBriefing": None,
        "leadIds": [s1["id"], s2["id"]],
        "stories": [s1, s2, s3],
        "stats": {"clusters": 3, "passed": 3, "totalQualified": 3, "below_threshold": 0, "rawFetched": 20, "articlesAnalysed": 15},
        "sourcesStatus": sources_status,
        "archiveMeta": {"totalDays": 43, "totalItems": 995},
    }


class TestP01ArchiveAndTerms(unittest.TestCase):
    def test_bps_not_in_tw_term_map_and_normalize_idempotent(self) -> None:
        self.assertNotIn("基點", fn.TW_TERM_MAP)
        samples = [
            "聯準會升息25基點",
            "聯準會升息25個基點",
            "升息50個個個個個基點可能",
            "美債殖利率急彈 13 " + "個" * 41 + "基點至 4.99%",
        ]
        for s in samples:
            once = fn.normalize_tw_terms(s)
            twice = fn.normalize_tw_terms(once)
            self.assertEqual(once, twice, f"Non-idempotent for {s!r}")
            self.assertNotIn("個個基點", once)
            self.assertIn("個基點", once)

        # Every TW_TERM_MAP target must be idempotent under normalize_tw_terms
        for k, v in fn.TW_TERM_MAP.items():
            once = fn.normalize_tw_terms(k)
            twice = fn.normalize_tw_terms(once)
            self.assertEqual(once, twice, f"TW_TERM_MAP entry {k!r}->{v!r} is non-idempotent")

    def test_archive_self_heal_once_and_immutable_closed_shards_and_item_id(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pub = Path(tmp)
            arch_dir = pub / "archive"
            arch_dir.mkdir()
            legacy = pub / "news_archive.json"

            # Closed month 2026-11 has corrupted 個×5 基點
            nov_shard = {
                "schemaVersion": 1,
                "month": "2026-11",
                "updatedAt": "2026-12-01 08:00",
                "totalDays": 1,
                "totalItems": 1,
                "days": [{
                    "date": "2026-11-11",
                    "weekday": "星期三",
                    "items": [{
                        "title": "美債彈升 13 個個個個個基點",
                        "outline": "單日急彈 13 個個個個個基點至 4.99%。",
                        "source": "經濟日報",
                        "section": "business_tech",
                        "url": "https://money.udn.com/old1",
                        "score": 88,
                    }],
                }],
            }
            # Closed month 2026-12 is already clean
            dec_shard = {
                "schemaVersion": 1,
                "month": "2026-12",
                "updatedAt": "2026-12-31 20:00",
                "totalDays": 1,
                "totalItems": 1,
                "days": [{
                    "date": "2026-12-10",
                    "weekday": "星期四",
                    "items": [{
                        "title": "聯準會降息 25 個基點",
                        "outline": "聯準會如預期降息 25 個基點。",
                        "source": "經濟日報",
                        "section": "business_tech",
                        "url": "https://money.udn.com/old2",
                        "score": 90,
                    }],
                }],
            }
            (arch_dir / "2026-11.json").write_text(json.dumps(nov_shard, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
            (arch_dir / "2026-12.json").write_text(json.dumps(dec_shard, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
            idx = {
                "schemaVersion": 1,
                "updatedAt": "2026-12-31 20:00",
                "totalDays": 2,
                "totalItems": 2,
                "months": [
                    {"month": "2026-12", "file": "2026-12.json", "days": 1, "items": 1, "latestDate": "2026-12-10"},
                    {"month": "2026-11", "file": "2026-11.json", "days": 1, "items": 1, "latestDate": "2026-11-11"},
                ],
            }
            (arch_dir / "index.json").write_text(json.dumps(idx, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")

            dec_bytes_before = (arch_dir / "2026-12.json").read_bytes()

            # Run 1 on 2027-01-15
            payload1 = {
                "dataMode": "live",
                "date": "2027-01-15",
                "weekday": "星期五",
                "updatedAt": "2027-01-15 08:00",
                "stories": [{
                    "id": "sabc12345",
                    "title": "台積電資本支出達 380 億美元",
                    "summary": "台積電公布最新資本支出規劃達 380 億美元，鎖定 2 奈米與先進封裝。",
                    "source": "經濟日報",
                    "section": "business_tech",
                    "url": "https://money.udn.com/new1",
                    "score": 92,
                    "publishedAt": "2027-01-15T07:30:00+08:00",
                    "core_facts": [{"metric": "380億美元", "text": "資本支出 380 億美元。"}],
                }],
            }
            fn.update_news_archive(legacy, payload1)

            nov_after_run1 = (arch_dir / "2026-11.json").read_bytes()
            dec_after_run1 = (arch_dir / "2026-12.json").read_bytes()
            jan_data = json.loads((arch_dir / "2027-01.json").read_text(encoding="utf-8"))

            # 2026-11 repaired once; 2026-12 completely untouched (byte-identical)
            nov_text = nov_after_run1.decode("utf-8")
            self.assertNotIn("個個基點", nov_text)
            self.assertIn("13 個基點", nov_text)
            self.assertEqual(dec_bytes_before, dec_after_run1)

            # New archive item must carry story id
            jan_item = jan_data["days"][0]["items"][0]
            self.assertEqual(jan_item.get("id"), "sabc12345")

            # Run 2 with later updatedAt and new story: BOTH 2026-11 and 2026-12 MUST be 0-byte unchanged!
            payload2 = dict(payload1)
            payload2["updatedAt"] = "2027-01-15 16:00"
            payload2["stories"] = list(payload1["stories"]) + [{
                "id": "sdef67890",
                "title": "歐盟 CBAM 碳費申報啟動",
                "summary": "歐盟碳邊境調整機制正式邁入申報期，每公噸碳價達 85 歐元。",
                "source": "FT Climate Capital",
                "section": "esg",
                "esgDimensions": ["E 氣候與減碳"],
                "url": "https://ft.com/cbam-2027",
                "score": 88,
                "publishedAt": "2027-01-15T15:00:00+08:00",
                "core_facts": [],
            }]
            fn.update_news_archive(legacy, payload2)

            self.assertEqual(nov_after_run1, (arch_dir / "2026-11.json").read_bytes())
            self.assertEqual(dec_after_run1, (arch_dir / "2026-12.json").read_bytes())


class TestP02HtmlSanitization(unittest.TestCase):
    def test_clean_text_unescapes_before_stripping_tags(self) -> None:
        raw = "&lt;p&gt;先進製程測試介面廠營運成長。&lt;/p&gt; &lt;h6&gt;關鍵重點&lt;/h6&gt;"
        cleaned = fn.clean_text(raw)
        self.assertNotIn("<p>", cleaned)
        self.assertNotIn("</p>", cleaned)
        self.assertNotIn("<h6>", cleaned)
        self.assertIn("先進製程測試介面廠營運成長。", cleaned)

        double_encoded = "&amp;lt;p&amp;gt;雙層跳脫測試內容。&amp;lt;/p&amp;gt;"
        cleaned2 = fn.clean_text(double_encoded)
        self.assertNotIn("<p>", cleaned2)
        self.assertIn("雙層跳脫測試內容。", cleaned2)

    def test_parse_cnyes_json_and_feed_and_split_sentences_strip_escaped_html(self) -> None:
        spec = fn.SOURCE_BY_ID["cnyes"]
        feed = spec.feeds[0]
        raw_json = json.dumps({
            "items": {
                "data": [{
                    "newsId": 999123,
                    "title": "&lt;p&gt;台積電先進封裝產能倍增&lt;/p&gt;",
                    "summary": "&lt;p&gt;景美科技表示今年資本支出成長 25%。&lt;/p&gt; &lt;h6&gt;小標&lt;/h6&gt; &lt;p&gt;法人看好後續營運動能。&lt;/p&gt;",
                    "publishAt": int(datetime(2027, 1, 2, 9, 0, tzinfo=fn.TZ).timestamp()),
                }]
            }
        })
        arts = fn.parse_cnyes_json(raw_json, spec, feed)
        self.assertEqual(len(arts), 1)
        self.assertNotIn("<p>", arts[0].summary)
        self.assertNotIn("<h6>", arts[0].summary)
        self.assertNotIn("<p>", arts[0].title)

        rss_xml = """<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel><item>
          <title>&lt;p&gt;聯準會維持利率不變&lt;/p&gt;</title>
          <link>https://money.udn.com/money/story/5612/123456</link>
          <description>&amp;lt;p&amp;gt;美國聯準會宣布基準利率維持區間不變，市場關注通膨動向。&amp;lt;/p&amp;gt;</description>
          <pubDate>Sat, 02 Jan 2027 08:00:00 +0800</pubDate>
        </item></channel></rss>"""
        udn_arts = fn.parse_feed(rss_xml, fn.SOURCE_BY_ID["udn"], fn.SOURCE_BY_ID["udn"].feeds[0])
        self.assertEqual(len(udn_arts), 1)
        self.assertNotIn("<p>", udn_arts[0].summary)
        self.assertIn("美國聯準會宣布", udn_arts[0].summary)

        sents = fn.split_sentences("&lt;p&gt;這是一段完整的實證研究報告，營收成長達 25%。&lt;/p&gt;")
        self.assertEqual(len(sents), 1)
        self.assertNotIn("<p>", sents[0])


class TestP03SeriesPrefixAndDateSafety(unittest.TestCase):
    def test_series_prefix_stripped_but_dates_preserved(self) -> None:
        self.assertEqual(fn.clean_text("資安投資熱2/企業導入零信任架構"), "企業導入零信任架構")
        self.assertEqual(fn.clean_text("深度專題1/台灣能源轉型之路"), "台灣能源轉型之路")
        self.assertEqual(
            fn.clean_text("台積電法說1/14登場 聚焦營運展望與資本支出"),
            "台積電法說1/14登場 聚焦營運展望與資本支出",
        )
        self.assertEqual(
            fn.clean_text("聯準會12/25公布最新決議"),
            "聯準會12/25公布最新決議",
        )
        self.assertEqual(
            fn.clean_text("台積電Q1/Q2營運展望"),
            "台積電Q1/Q2營運展望",
        )


class TestP04TranslationCacheSafety(unittest.TestCase):
    def test_empty_cached_summary_does_not_mark_translated_when_orig_non_empty(self) -> None:
        art = _make_article(
            "wsj",
            title="Trump Raises Canada Auto Tariffs to 35%",
            summary="The Canadian trade minister said he would continue negotiations.",
            url="https://www.wsj.com/articles/canada-tariff",
            translated=False,
        )
        cache = {
            "translations_by_url": {
                art.url: ("川普將加拿大汽車關稅提高至 35%", ""),
            },
            "translations_by_orig": {},
        }
        reused = fn.apply_translation_cache([art], cache)
        self.assertEqual(reused, 0)
        self.assertFalse(art.translated)

        # When summary_orig is empty, title-only cache hit IS valid
        art_no_sum = _make_article(
            "wsj",
            title="Trump Raises Canada Auto Tariffs to 35%",
            summary="",
            url="https://www.wsj.com/articles/canada-tariff",
            translated=False,
        )
        reused2 = fn.apply_translation_cache([art_no_sum], cache)
        self.assertEqual(reused2, 1)
        self.assertTrue(art_no_sum.translated)

    def test_load_existing_cache_does_not_clobber_non_empty_summary_with_empty(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pub = Path(tmp)
            now = datetime(2027, 1, 2, 10, 0, tzinfo=fn.TZ)
            wsj_url = "https://www.wsj.com/articles/tariff-1"
            data = {
                "dataMode": "live",
                "generatedAt": now.isoformat(timespec="seconds"),
                "stories": [
                    {
                        "url": "https://money.udn.com/wrapper",
                        "title": "關稅新聞總覽",
                        "summary": "中文摘要內容超過九十字。" * 8,
                        "source": "經濟日報",
                        "sources": [
                            {"media": "WSJ 華爾街日報", "url": wsj_url, "headline": "川普提高關稅至 35%"},
                        ],
                    },
                    {
                        "url": wsj_url,
                        "title": "川普提高關稅至 35%",
                        "titleOriginal": "Trump Raises Tariffs to 35%",
                        "summary": "加拿大貿易部長表示將持續與美方談判關稅問題。",
                        "source": "WSJ 華爾街日報",
                        "sources": [],
                    },
                ],
            }
            (pub / "daily_news.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            loaded = fn.load_existing_cache(pub)
            tr = loaded["translations_by_url"].get(wsj_url)
            self.assertIsNotNone(tr)
            self.assertEqual(tr[1], "加拿大貿易部長表示將持續與美方談判關稅問題。")


class TestP05ClusteringPrecision(unittest.TestCase):
    def setUp(self) -> None:
        self.strong = fn._compile(fn.STRONG_ENTITIES)
        self.weak = fn._compile(fn.WEAK_ENTITIES)

    def test_generic_4gram_contains_required_terms(self) -> None:
        for term in ("資料中心", "就業機會", "人工智慧", "半導體廠"):
            self.assertIn(term, fn.GENERIC_4GRAM)

    def test_starcloud_does_not_merge_with_nvidia_smuggling(self) -> None:
        a1 = _make_article(
            "cnyes",
            "輝達投資 Starcloud 獲 FCC 核准部署軌道資料中心",
            "新創公司 Starcloud 獲 FCC 核准在太空軌道建置太陽能資料中心，輝達參與投資。",
        )
        a2 = _make_article(
            "technews",
            "傳賣家提議燒毀韓國資料中心掩護輝達伺服器走私中國",
            "外媒引述走私者說法指出，不法賣家企圖燒毀韓國資料中心以掩護輝達伺服器流入中國。",
        )
        fn.annotate([a1, a2], self.strong, self.weak)
        self.assertFalse(fn.similar(a1, a2))

    def test_openai_anthropic_entities_not_readded_as_event_tokens(self) -> None:
        a1 = _make_article(
            "cnbc",
            "紐約通過安全法案規範 OpenAI 與 Anthropic 模型透明度",
            "紐約州議會通過 AI 安全監管法案，要求大型前沿模型開發商披露安全評估報告。",
            title_orig="New York passes AI safety regulation for OpenAI and Anthropic",
            summary_orig="New York lawmakers passed AI safety rules for frontier labs.",
            translated=True,
        )
        a2 = _make_article(
            "ctee",
            "輝達2027王牌不是晶片 OpenAI、Anthropic都被點名合作",
            "法人看好輝達軟體生態系布局，點名 OpenAI 與 Anthropic 將持續擴大算力採購。",
        )
        fn.annotate([a1, a2], self.strong, self.weak)
        self.assertNotIn("openai", a1.tokens)
        self.assertNotIn("anthropic", a1.tokens)
        self.assertNotIn("openai", a2.tokens)
        self.assertNotIn("anthropic", a2.tokens)
        self.assertFalse(fn.similar(a1, a2))

    def test_micron_does_not_merge_with_reddit_and_subjects_detected(self) -> None:
        a1 = _make_article(
            "ctee",
            "美光砸2500億美元在美擴建半導體廠，創造數萬就業機會",
            "美光宣布擴大美國記憶體半導體廠投資計畫，預計帶動龐大就業機會。",
        )
        a2 = _make_article(
            "cnyes",
            "Reddit執行長看好AI將創造更多工作與就業機會",
            "Reddit 執行長受訪時表示，人工智慧長期將創造新型態工作與就業機會。",
        )
        a3 = _make_article(
            "technews",
            "Starcloud宣布打造太空太陽能資料中心",
            "Starcloud 宣布啟動軌道太陽能運算計畫。",
        )
        fn.annotate([a1, a2, a3], self.strong, self.weak)
        self.assertEqual(a1.subj, "美光")
        self.assertEqual(a2.subj.lower(), "reddit")
        self.assertEqual(a3.subj.lower(), "starcloud")
        self.assertFalse(fn.similar(a1, a2))


class TestP06GeminiCacheAndAlignment(unittest.TestCase):
    def test_default_gemini_model_unified_to_flash_lite(self) -> None:
        src = (REPO_ROOT / "scripts" / "fetch_news.py").read_text(encoding="utf-8")
        self.assertNotIn('"gemini-2.5-flash"', src)
        self.assertIn("gemini-2.5-flash-lite", src)

    def test_llm_cache_roundtrip_and_80_cap(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pub = Path(tmp)
            now = datetime(2027, 1, 2, 10, 0, tzinfo=fn.TZ)
            llm_entries = {
                f"https://example.com/s{i}": {"articleType": "news", "perspectiveTag": "產業與供應鏈"}
                for i in range(95)
            }
            pruned = fn._prune_llm_cache(llm_entries, ["https://example.com/s0", "https://example.com/s94"], max_entries=80)
            self.assertEqual(len(pruned), 80)
            self.assertIn("https://example.com/s0", pruned)
            self.assertIn("https://example.com/s94", pruned)

            (pub / "daily_news.json").write_text(
                json.dumps({
                    "dataMode": "live",
                    "generatedAt": now.isoformat(timespec="seconds"),
                    "llmCache": pruned,
                    "stories": [],
                }, ensure_ascii=False),
                encoding="utf-8",
            )
            loaded = fn.load_existing_cache(pub)
            self.assertEqual(len(loaded["llm_cache"]), 80)
            self.assertIn("https://example.com/s0", loaded["llm_cache"])

    def test_enrich_stories_with_llm_strict_alignment_guard(self) -> None:
        stories = [
            {"id": "s1", "url": "https://example.com/1", "title": "原始標題一", "summary": "原始摘要一超過二十四個字以確保完整度測試驗證。", "articleType": "news", "media_perspectives": [{"angle": "產業與供應鏈"}]},
            {"id": "s2", "url": "https://example.com/2", "title": "原始標題二", "summary": "原始摘要二超過二十四個字以確保完整度測試驗證。", "articleType": "news", "media_perspectives": [{"angle": "產業與供應鏈"}]},
        ]

        # Misaligned response: only 1 item without id/index -> must NOT corrupt stories
        bad_resp_body = json.dumps({
            "candidates": [{"content": {"parts": [{"text": json.dumps([
                {"articleType": "opinion", "refinedTitle": "錯位標題覆寫測試內容"}
            ])}]}}]
        }).encode("utf-8")

        class _FakeResp:
            def __init__(self, payload_bytes: bytes) -> None:
                self._buf = io.BytesIO(payload_bytes)
            def read(self, n: int = -1) -> bytes:
                return self._buf.read(n)
            def __enter__(self) -> "_FakeResp":
                return self
            def __exit__(self, *exc: object) -> None:
                pass

        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": "test-key"}), \
             mock.patch("urllib.request.urlopen", return_value=_FakeResp(bad_resp_body)):
            cache_out = fn.enrich_stories_with_llm(stories, {})
        self.assertEqual(stories[0]["title"], "原始標題一")
        self.assertEqual(stories[1]["title"], "原始標題二")
        self.assertEqual(cache_out, {})

        # Out-of-order response WITH explicit id -> must match by id accurately
        good_resp_body = json.dumps({
            "candidates": [{"content": {"parts": [{"text": json.dumps([
                {"id": "s2", "articleType": "opinion", "refinedTitle": "精修後的第二篇標題內容"},
                {"id": "s1", "articleType": "news", "refinedTitle": "精修後的第一篇標題內容"},
            ])}]}}]
        }).encode("utf-8")
        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": "test-key"}), \
             mock.patch("urllib.request.urlopen", return_value=_FakeResp(good_resp_body)):
            cache_out2 = fn.enrich_stories_with_llm(stories, {})
        self.assertEqual(stories[0]["title"], "精修後的第一篇標題內容")
        self.assertEqual(stories[1]["title"], "精修後的第二篇標題內容")
        self.assertEqual(stories[1]["articleType"], "opinion")
        self.assertIn("https://example.com/1", cache_out2)
        self.assertIn("https://example.com/2", cache_out2)


class TestP07IndependentCacheTTL(unittest.TestCase):
    def test_ndc_yutinghao_and_charts_use_own_fetched_at_not_generated_at(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pub = Path(tmp)
            now = datetime(2027, 1, 2, 12, 0, tzinfo=fn.TZ)
            # payload.generatedAt is very fresh (10 min ago), BUT ndc/yutinghao/charts are stale (>12h / >6h)
            stale_ndc_ts = (now - timedelta(hours=15)).isoformat(timespec="seconds")
            stale_yt_ts = (now - timedelta(hours=8)).isoformat(timespec="seconds")
            stale_chart_ts = (now - timedelta(hours=8)).isoformat(timespec="seconds")
            data = {
                "dataMode": "live",
                "generatedAt": (now - timedelta(minutes=10)).isoformat(timespec="seconds"),
                "chartHistoriesFetchedAt": stale_chart_ts,
                "macro_indicators": [{
                    "id": "ndc",
                    "status": "ok",
                    "value": 40,
                    "asOf": "2026-10",
                    "fetchedAt": stale_ndc_ts,
                    "history": [35, 36, 38, 39, 40],
                }],
                "yutinghaoBriefing": {
                    "fetchedAt": stale_yt_ts,
                    "latest": {"title": "2027/01/01(五) 測試集", "videoId": "abc123", "publishedAt": "2027-01-01 09:00"},
                },
                "stories": [],
            }
            (pub / "daily_news.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            loaded = fn.load_existing_cache(pub, now=now)
            self.assertIsNone(loaded["ndc"], "Stale ndc (>12h) must NOT be reused even if generatedAt is fresh")
            self.assertFalse(loaded["cache_fresh"], "Stale chart histories (>6h) must NOT be cache_fresh")
            self.assertGreater(loaded["yutinghao_age_h"], 6.0)

            # Now test missing fetchedAt on ndc (legacy poisoned cache) -> must expire immediately
            del data["macro_indicators"][0]["fetchedAt"]
            (pub / "daily_news.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            loaded_legacy = fn.load_existing_cache(pub, now=now)
            self.assertIsNone(loaded_legacy["ndc"])

            # Fresh fetchedAt within TTL -> must be reused
            data["macro_indicators"][0]["fetchedAt"] = (now - timedelta(hours=2)).isoformat(timespec="seconds")
            data["yutinghaoBriefing"]["fetchedAt"] = (now - timedelta(hours=2)).isoformat(timespec="seconds")
            data["chartHistoriesFetchedAt"] = (now - timedelta(hours=2)).isoformat(timespec="seconds")
            (pub / "daily_news.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            loaded_fresh = fn.load_existing_cache(pub, now=now)
            self.assertIsNotNone(loaded_fresh["ndc"])
            self.assertTrue(loaded_fresh["cache_fresh"])
            self.assertLessEqual(loaded_fresh["yutinghao_age_h"], 3.0)


class TestP1DataQualityAndSecurity(unittest.TestCase):
    def test_weekday_preopen_status_not_closed(self) -> None:
        # Monday 2027-01-04 08:30 TPE (pre-open, quotes asOf 2027-01-01 / 2027-01-02)
        mon_preopen = datetime(2027, 1, 4, 8, 30, tzinfo=fn.TZ)
        payload = _sample_payload(now=mon_preopen)
        briefing_text = " ".join(payload["dailyBriefing"]["points"])
        self.assertIn("開盤前・前日收盤", briefing_text)
        self.assertNotIn("休市收盤脈動", briefing_text)

        with tempfile.TemporaryDirectory() as tmp:
            html_path = Path(tmp) / "index.html"
            fn.render_dashboard_html(payload, html_path, now=mon_preopen)
            html_doc = html_path.read_text(encoding="utf-8")
            self.assertIn("開盤前・前日收盤", html_doc)
            self.assertNotIn('data-closed="true">休市中', html_doc)

        # Saturday 2027-01-02 10:00 TPE -> closed!
        sat_morning = datetime(2027, 1, 2, 10, 0, tzinfo=fn.TZ)
        sat_payload = _sample_payload(now=sat_morning)
        self.assertIn("休市收盤脈動", " ".join(sat_payload["dailyBriefing"]["points"]))

    def test_summary_hygiene_strips_wp_ellipsis_cta_bylines_and_never_cuts_numbers(self) -> None:
        # WordPress [...] / […]
        wp = "星鏈計畫擴大部署軌道衛星，強化全球偏鄉覆蓋率。軌道資料中心，衛 […]。"
        trimmed_wp = fn.trim_complete_summary(fn.clean_text(wp), 320)
        self.assertNotIn("[…]", trimmed_wp)
        self.assertNotIn("[...]", trimmed_wp)

        # TechOrange promo CTA
        cta = "AI Agent 導入了，獲利為何還沒跟上？立即下載《2027 趨勢觀察報告》掌握企業落地關鍵！輝達發布最新世代推論晶片，效能提升 40%。"
        cleaned_cta = fn.clean_text(cta)
        self.assertNotIn("立即下載", cleaned_cta)
        self.assertNotIn("2027 趨勢觀察報告", cleaned_cta)
        self.assertIn("輝達發布最新世代推論晶片", cleaned_cta)

        # Tortoise-shell brackets & 商傳媒 bylines
        b1 = fn.clean_text("〔記者鄭琪芳/台北報導〕財政部公布最新稅收統計。")
        b2 = fn.clean_text("〔編譯魏國金/綜合報導〕美國商務部宣布新規定。")
        b3 = fn.clean_text("商傳媒|吳承岳/台北報導 台股今日收紅。")
        self.assertNotIn("鄭琪芳", b1)
        self.assertNotIn("魏國金", b2)
        self.assertNotIn("商傳媒", b3)
        self.assertIn("財政部公布", b1)
        self.assertIn("台股今日收紅", b3)

        # Mid-number truncation safety: 2.5 must never become 2。; dangling 投後估值2 must not become 投後估值2。
        dangling = "Starcloud 完成新一輪私募融資，投後估值2"
        out_dangling = fn.trim_complete_summary(dangling, 320)
        self.assertNotIn("估值2。", out_dangling)

        long_with_dec = "甲乙丙丁戊己庚辛壬癸子丑寅卯，預估利率上調2.5" + "個百分點並持續影響全球市場定價結構" * 20
        out_dec = fn.trim_complete_summary(long_with_dec, max_len=23)
        self.assertNotIn("2。", out_dec)
        self.assertNotIn("2…", out_dec)

    def test_anon_re_angle_profiles_tnl_article_type_and_pr_filters(self) -> None:
        # ANON_RE
        self.assertIsNotNone(fn.ANON_RE.search("傳賣家提議燒毀韓國資料中心"))
        self.assertIsNotNone(fn.ANON_RE.search("外媒引述不具名官員說法"))
        self.assertIsNone(fn.ANON_RE.search("傳統產業加速數位轉型"))

        # ANGLE_PROFILES["公共治理與法制"]
        angle = fn.score_article_angle(
            "財政部說明普發一萬與國民年金補助預算財源配置，檢視稅制與社會福利衝擊。",
            title="財政部回應普發一萬與國民年金補助預算",
        )
        self.assertEqual(angle, "公共治理與法制")

        # detect_article_type for tnl factual reporting
        tnl_news = _make_article(
            "tnl",
            "校事會議將退場，教育部預告修法草案強化處理機制",
            "教育部預告修正高級中等以下學校教師解聘不續聘停聘或資遣辦法草案，調整校事會議運作。",
        )
        self.assertEqual(fn.detect_article_type([tnl_news], tnl_news), "news")
        tnl_op = _make_article(
            "tnl",
            "從這場政策風波看台灣教育改革的結構困局",
            "作者認為現行制度面臨深層結構反思。",
        )
        self.assertEqual(fn.detect_article_type([tnl_op], tnl_op), "opinion")

        # PR & Roundup filtering
        for bad_title in (
            "富采奪本屆淨零標章唯一金級肯定",
            "台股創高以下為本周大事回顧",
            "永續金融簡介：Fervo、國家電網、阿爾卡薩、越南",
        ):
            a = _make_article("cnyes_esg", bad_title, "一般新聞內文測試。")
            self.assertFalse(fn.is_relevant(a), f"Should filter PR/roundup: {bad_title}")

    def test_tw_esg_sources_not_blackholed(self) -> None:
        now = datetime(2027, 1, 2, 10, 0, tzinfo=fn.TZ)
        einfo_art = _make_article(
            "tw_einfo",
            "環境部碳費制度與 2030 年淨零減碳自主減量目標上路，預計涵蓋 280 家高排碳企業",
            "",  # Google News RSS often yields empty summary
            url="https://news.google.com/rss/articles/CBMiTestEinfo",
            published=now - timedelta(hours=3),
        )
        stories, _, _ = fn.build_stories([einfo_art], threshold=60, target_count=10, now=now)
        self.assertEqual(len(stories), 1)
        self.assertEqual(stories[0]["section"], "esg")
        self.assertTrue(len(stories[0]["summary"].strip()) >= 20)

    def test_weekend_grace_aligned_between_build_stories_and_validate(self) -> None:
        # Saturday 10:00 TPE -> weekend_grace active (allows 36h-old business_tech story from Thursday 22:00)
        sat_now = datetime(2027, 1, 2, 10, 0, tzinfo=fn.TZ)
        thu_night = sat_now - timedelta(hours=36)  # 2026-12-31 22:00 (2 days ago!)
        art = _make_article(
            "ithome",
            "微軟擴大投資 800 億美元建置企業雲端 AI 算力與資安防禦系統",
            "微軟公布新一年度 800 億美元資本支出與供應鏈擴張計畫，強化企業級雲端算力與資安合規監管能力，帶動台灣伺服器代工廠營收年增 35%。",
            published=thu_night,
        )
        stories, _, _ = fn.build_stories([art], threshold=60, target_count=10, now=sat_now)
        self.assertEqual(len(stories), 1)

        payload = _sample_payload(now=sat_now)
        payload["stories"] = stories
        payload["threshold"] = 60
        problems = fn.validate(payload, now=sat_now)
        self.assertEqual(problems, [])

    def test_http_get_and_fetch_head_meta_reject_non_http_schemes(self) -> None:
        with self.assertRaises(ValueError):
            fn.http_get("file:///etc/passwd")
        with self.assertRaises(ValueError):
            fn.http_get("ftp://example.com/feed.xml")
        self.assertEqual(fn.fetch_head_meta("file:///etc/passwd"), (None, None))
        self.assertEqual(fn.fetch_head_meta("javascript:alert(1)"), (None, None))

    def test_punctuation_glue_no_year_only_metric_and_no_dead_code(self) -> None:
        self.assertEqual(fn.normalize_cjk_punctuation("S6000:稱霸市場"), "S6000：稱霸市場")
        self.assertEqual(fn.normalize_cjk_punctuation("市占率達97%,2026年持續領先"), "市占率達97%，2026年持續領先")
        self.assertEqual(fn.normalize_cjk_punctuation("09:45 報價 1,200元"), "09:45 報價 1,200元")

        art = _make_article(
            "udn",
            "全球半導體資本支出布局",
            "業界普遍預期 2026年 將進入新一輪技術更迭週期。同時多家廠商積極布局先進封裝產線。",
        )
        facts = fn.core_facts([art], summary_text="完全不同的摘要。")
        for f in facts:
            self.assertNotIn(f["metric"], ("2026年", "2025年", "2027年"))

        self.assertFalse(hasattr(fn, "fetch_source"))
        self.assertFalse(hasattr(fn, "fetch_og_image"))


class TestLockedSharedInterfacesSSR(unittest.TestCase):
    def test_ssr_html_matches_all_locked_shared_interfaces(self) -> None:
        now = datetime(2027, 1, 2, 10, 0, tzinfo=fn.TZ)
        payload = _sample_payload(now=now, has_source_error=False)

        # dailyBriefing targets contract
        db = payload["dailyBriefing"]
        self.assertIn("points", db)
        self.assertIn("targets", db)
        self.assertEqual(len(db["targets"]), 3)
        self.assertEqual(db["targets"][0], {"type": "story", "id": "slead0001"})
        self.assertEqual(db["targets"][1], {"type": "story", "id": "sesg00002"})
        self.assertEqual(db["targets"][2], {"type": "tab", "tab": "markets"})

        with tempfile.TemporaryDirectory() as tmp:
            html_path = Path(tmp) / "index.html"
            fn.render_dashboard_html(payload, html_path, now=now)
            doc = html_path.read_text(encoding="utf-8")

            # 1. Interactive 30s briefing buttons
            self.assertIn('class="exec-briefing__btn"', doc)
            self.assertIn('data-briefing-story="slead0001"', doc)
            self.assertIn('data-briefing-story="sesg00002"', doc)
            self.assertIn('data-briefing-tab="markets"', doc)
            self.assertIn('class="exec-briefing__idx"', doc)
            self.assertIn('class="exec-briefing__text"', doc)
            self.assertIn('class="exec-briefing__arrow"', doc)

            # 2. Pure-text #hide-read-btn (zero digits!)
            m_hide = re.search(r'<button[^>]*id="hide-read-btn"[^>]*>(.*?)</button>', doc, re.S)
            self.assertIsNotNone(m_hide)
            self.assertIn("data-toggle-hide-read", m_hide.group(0))
            self.assertIn('aria-pressed="false"', m_hide.group(0))
            self.assertEqual(m_hide.group(1).strip(), "隱藏已讀")
            self.assertIsNone(re.search(r"\d", m_hide.group(1)))

            # 3. Clickable .esg-pillar button & .story-actions with .cite-btn beside .bookmark-btn
            self.assertIn('<button type="button" class="esg-pillar"', doc)
            self.assertIn('data-jump-esg-pillar="E 氣候與減碳"', doc)
            self.assertIn('class="story-actions"', doc)
            self.assertIn('class="cite-btn" data-copy-cite="slead0001"', doc)
            self.assertIn(">引用</button>", doc)

            # 4. .story-meta__score a11y + collapsed .factcheck-drawer inert & aria-hidden
            self.assertRegex(
                doc,
                r'class="story-meta__item story-meta__score"[^>]*role="button"[^>]*aria-expanded="false"[^>]*aria-controls="drawer-lead-slead0001"',
            )
            self.assertIn('id="drawer-lead-slead0001" class="factcheck-drawer" data-open="false" aria-hidden="true" inert', doc)
            self.assertIn('id="drawer-front-ssec00003" class="factcheck-drawer" data-open="false" aria-hidden="true" inert', doc)

            # 5. Hero Lead #1 fetchpriority="high" (eager, no lazy); Lead #2 loading="lazy" decoding="async"
            m_img1 = re.search(r'<img[^>]*src="https://img\.example\.com/lead1\.jpg"[^>]*>', doc)
            m_img2 = re.search(r'<img[^>]*src="https://img\.example\.com/lead2\.jpg"[^>]*>', doc)
            self.assertIsNotNone(m_img1)
            self.assertIsNotNone(m_img2)
            self.assertIn('fetchpriority="high"', m_img1.group(0))
            self.assertNotIn('loading="lazy"', m_img1.group(0))
            self.assertIn('loading="lazy"', m_img2.group(0))
            self.assertIn('decoding="async"', m_img2.group(0))

            # 6. Dark theme color #0A0C10
            self.assertIn("#0A0C10", doc)
            self.assertNotIn("#181A20", doc)

            # 7. Non-blocking Google Fonts + noscript
            self.assertIn('fonts.googleapis.com/css2?', doc)
            self.assertIn('media="print" onload="this.media=\'all\'"', doc)
            self.assertIn("<noscript><link", doc)

            # 8. Colophon <details> collapsed when no source errors
            self.assertIn('<details id="source-diagnostics-details" class="colophon__details">', doc)
            self.assertIn('<summary class="colophon__summary">媒體來源連線狀態明細</summary>', doc)

            # 9. #toast-region and #kbd-modal shortcuts e & h
            self.assertIn('<div id="toast-region" class="toast-region" role="status" aria-live="polite" hidden aria-hidden="true"></div>', doc)
            self.assertIn("<kbd>e</kbd>", doc)
            self.assertIn("<kbd>h</kbd>", doc)

            # Verify colophon <details> auto-opens when any source has error
            err_payload = _sample_payload(now=now, has_source_error=True)
            err_html = Path(tmp) / "index_err.html"
            fn.render_dashboard_html(err_payload, err_html, now=now)
            self.assertIn('<details id="source-diagnostics-details" class="colophon__details" open>', err_html.read_text(encoding="utf-8"))


class TestNotifyScriptHardening(unittest.TestCase):
    def test_notify_sh_safe_env_parsing_and_silent_curl(self) -> None:
        script_path = REPO_ROOT / "scripts" / "notify.sh"
        content = script_path.read_text(encoding="utf-8")
        self.assertNotRegex(content, r"(?m)^\s*source\s+")
        self.assertIn("-o /dev/null", content)

        # Functional test in isolated temp dir: must NOT execute injected command in .env.local
        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            tscripts = troot / "scripts"
            tbin = troot / "bin"
            tscripts.mkdir()
            tbin.mkdir()
            copied_notify = tscripts / "notify.sh"
            shutil.copy2(script_path, copied_notify)

            pwn_marker = troot / "pwned"
            curl_log = troot / "curl_args.txt"
            (troot / ".env.local").write_text(
                f"# comment\n$(touch '{pwn_marker}')\nNTFY_TOPIC = \"  safe-topic-123  \" \n",
                encoding="utf-8",
            )
            fake_curl = tbin / "curl"
            fake_curl.write_text(
                f"#!/usr/bin/env bash\nprintf '%s\\n' \"$@\" > '{curl_log}'\n",
                encoding="utf-8",
            )
            fake_curl.chmod(fake_curl.stat().st_mode | stat.S_IEXEC)

            env = dict(os.environ)
            env.pop("NTFY_TOPIC", None)
            env["PATH"] = f"{tbin}:{env.get('PATH', '')}"
            proc = subprocess.run(
                ["bash", str(copied_notify), "TestTitle", "TestMsg"],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertFalse(pwn_marker.exists(), ".env.local must NOT be executed as shell code!")
            args_logged = curl_log.read_text(encoding="utf-8").splitlines()
            self.assertIn("https://ntfy.sh/safe-topic-123", args_logged)
            self.assertIn("/dev/null", args_logged)


class TestEndToEndAndEdgeCases(unittest.TestCase):
    def test_real_archive_shards_self_heal_then_zero_byte_diff_on_second_run(self) -> None:
        src_arch = REPO_ROOT / "public" / "archive"
        if not (src_arch / "2026-11.json").exists() or not (src_arch / "2026-12.json").exists():
            self.skipTest("Real archive shards not present")
        with tempfile.TemporaryDirectory() as tmp:
            pub = Path(tmp)
            dst_arch = pub / "archive"
            shutil.copytree(src_arch, dst_arch)
            legacy = pub / "news_archive.json"

            payload_r1 = {
                "dataMode": "live",
                "date": "2027-01-02",
                "weekday": "星期六",
                "updatedAt": "2027-01-02 15:00",
                "stories": [{
                    "id": "sverify01",
                    "title": "測試歸檔自癒驗證報導",
                    "summary": "測試歸檔分片修復與第二次執行零位元組差異的完整敘述內容。",
                    "source": "經濟日報",
                    "section": "business_tech",
                    "url": "https://money.udn.com/verify-01",
                    "score": 90,
                    "publishedAt": "2027-01-02T14:30:00+08:00",
                    "core_facts": [],
                }],
            }
            fn.update_news_archive(legacy, payload_r1)
            nov_r1 = (dst_arch / "2026-11.json").read_bytes()
            dec_r1 = (dst_arch / "2026-12.json").read_bytes()
            self.assertNotIn("個個基點", nov_r1.decode("utf-8"))
            self.assertNotIn("個個基點", dec_r1.decode("utf-8"))

            payload_r2 = dict(payload_r1)
            payload_r2["updatedAt"] = "2027-01-02 18:00"
            fn.update_news_archive(legacy, payload_r2)
            self.assertEqual(nov_r1, (dst_arch / "2026-11.json").read_bytes())
            self.assertEqual(dec_r1, (dst_arch / "2026-12.json").read_bytes())

    def test_translate_articles_gemini_alignment_guard_and_index_mapping(self) -> None:
        a1 = _make_article("wsj", "First Headline", "First English summary body.", url="https://wsj.com/1", translated=False)
        a2 = _make_article("wsj", "Second Headline", "Second English summary body.", url="https://wsj.com/2", translated=False)

        class _FakeResp:
            def __init__(self, payload_bytes: bytes) -> None:
                self._buf = io.BytesIO(payload_bytes)
            def read(self, n: int = -1) -> bytes:
                return self._buf.read(n)
            def __enter__(self) -> "_FakeResp":
                return self
            def __exit__(self, *exc: object) -> None:
                pass

        # Length mismatch without index -> rejected (and GTX mocked to fail so we inspect Gemini guard)
        bad_body = json.dumps({
            "candidates": [{"content": {"parts": [{"text": json.dumps([
                {"title": "錯位譯文", "summary": "錯位摘要"}
            ])}]}}]
        }).encode("utf-8")
        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": "test-key"}), \
             mock.patch("urllib.request.urlopen", return_value=_FakeResp(bad_body)), \
             mock.patch.object(fn, "_translate_gtx_single", side_effect=RuntimeError("offline")):
            fn.translate_articles([a1, a2], None)
        self.assertFalse(a1.translated)
        self.assertFalse(a2.translated)

        # Out-of-order with explicit index -> aligned accurately
        good_body = json.dumps({
            "candidates": [{"content": {"parts": [{"text": json.dumps([
                {"index": 1, "title": "第二則標題", "summary": "第二則中文摘要。"},
                {"index": 0, "title": "第一則標題", "summary": "第一則中文摘要。"},
            ])}]}}]
        }).encode("utf-8")
        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": "test-key"}), \
             mock.patch("urllib.request.urlopen", return_value=_FakeResp(good_body)):
            fn.translate_articles([a1, a2], None)
        self.assertTrue(a1.translated)
        self.assertTrue(a2.translated)
        self.assertEqual(a1.title, "第一則標題")
        self.assertEqual(a2.title, "第二則標題")

    def test_starcloud_articles_do_merge_across_outlets(self) -> None:
        strong = fn._compile(fn.STRONG_ENTITIES)
        weak = fn._compile(fn.WEAK_ENTITIES)
        a1 = _make_article(
            "cnyes",
            "輝達助攻 Starcloud 8.8 萬顆衛星打造太空軌道資料中心，獲 FCC 核准",
            "新創公司 Starcloud 獲得美國 FCC 核准部署 8.8 萬顆衛星，打造太陽能軌道資料中心。",
        )
        a2 = _make_article(
            "technews",
            "FCC 核准 Starcloud 8.8 萬顆衛星星系，打造太陽能軌道資料中心",
            "FCC 正式核准 Starcloud 建置 8.8 萬顆衛星星系，啟動太空太陽能軌道資料中心。",
        )
        fn.annotate([a1, a2], strong, weak)
        self.assertTrue(fn.similar(a1, a2))

    def test_fetch_ndc_and_yutinghao_stamp_fetched_at(self) -> None:
        now = datetime(2027, 1, 2, 10, 0, tzinfo=fn.TZ)
        args = argparse.Namespace(ndc_score=38, ndc_light="紅燈", ndc_month="2026-11")
        ndc = fn.fetch_ndc_signal(args, now=now)
        self.assertEqual(ndc.get("fetchedAt"), now.isoformat(timespec="seconds"))
        self.assertEqual(ndc.get("asOf"), "2026-11")

        # Stale yutinghao cache (age=8h > 6h) on Saturday must NOT short-circuit to cached_brief
        stale_brief = {
            "fetchedAt": (now - timedelta(hours=8)).isoformat(timespec="seconds"),
            "latest": {"title": "2027/01/01(五) 舊集", "videoId": "oldvid", "publishedAt": "2027-01-01 09:00"},
        }
        yt_atom = """<?xml version="1.0" encoding="UTF-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
          <entry>
            <yt:videoId>newvid123</yt:videoId>
            <title>2027/01/02(六) 週末特輯【早晨財經速解讀】</title>
            <link href="https://www.youtube.com/watch?v=newvid123"/>
            <published>2027-01-02T09:00:00+08:00</published>
            <media:group><media:description>00:00 開場</media:description></media:group>
          </entry>
        </feed>""".encode("utf-8")
        with mock.patch.object(fn, "http_get", side_effect=[(yt_atom, "https://youtube.com", "utf-8"), RuntimeError("sc off")]):
            fresh = fn.fetch_yutinghao_briefing(sample_only=False, cached_brief=stale_brief, cache_age_h=8.0, now=now)
        self.assertEqual(fresh["latest"]["videoId"], "newvid123")
        self.assertEqual(fresh.get("fetchedAt"), now.isoformat(timespec="seconds"))

    def test_sample_mode_end_to_end_in_temp_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            out_json = tdir / "daily_news.json"
            out_html = tdir / "index.html"
            out_arch = tdir / "news_archive.json"
            with mock.patch.object(fn, "fetch_head_meta", return_value=(None, None)):
                rc = fn.main(["--sample", "--out", str(out_json), "--html", str(out_html), "--archive", str(out_arch)])
            self.assertEqual(rc, 0)
            payload = json.loads(out_json.read_text(encoding="utf-8"))
            self.assertIn("targets", payload["dailyBriefing"])
            self.assertIn("llmCache", payload)
            doc = out_html.read_text(encoding="utf-8")
            self.assertIn('id="hide-read-btn"', doc)
            self.assertIn('id="toast-region"', doc)
            self.assertIn('id="source-diagnostics-details"', doc)
            self.assertIn("#0A0C10", doc)


if __name__ == "__main__":
    unittest.main()
