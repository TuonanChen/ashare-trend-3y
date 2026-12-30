"""运行 python -B -m unittest discover -s app -p test_intraday.py，无需联网。"""

import json
import math
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import intraday


DAY = "2026-12-30"


def sample(code="000333", shares=False):
    symbol = intraday._symbol(code)
    fields = [""] * 60
    fields[2:7] = [code, "10.5", "10.0", "10", "350"]
    fields[9], fields[19] = "10.49", "10.51"
    fields[30:32] = ["20261230093143", "0.50"]
    fields[35] = "10.5/350/" + ("3575" if shares else "357500")
    fields[38], fields[59] = "2.81", "412"
    rows = (["0930 10 200 2000", "0931 10.50 350 3575"] if shares else
            ["0930 10 200 200000", "0931 10.50 350 357500"])
    data = {"data": {"date": "20261230", "data": rows}, "qt": {symbol: fields}}
    return {"code": 0, "data": {symbol: data}}


class ReadingTests(unittest.TestCase):
    def test_depth_and_market_units(self):
        for code, divisor in [("000333", 1), ("600036", 1), ("688018", 100), ("920001", 1)]:
            with self.subTest(code=code):
                source = sample(code, divisor == 100)
                symbol = intraday._symbol(code)
                qt = source["data"][symbol]["qt"][symbol]
                qt[7:9] = ["120", "230"]
                qt[9:19] = "10.49 4 10.48 8 10.47 10 10.46 32 10.45 2".split()
                qt[19:29] = "10.51 2 10.52 20 10.53 46 10.54 5 10.55 2".split()
                qt[39], qt[52], qt[53] = "15.01", "12.91", "16.21"
                qt[44:50] = "6416.06 7123.73 3.45 11 9 1.06".split()
                tick = intraday._parse(code, DAY, source)
                self.assertEqual(tick["bids"], [[10.49, 4], [10.48, 8], [10.47, 10],
                                                [10.46, 32], [10.45, 2]])
                self.assertEqual(tick["asks"], [[10.51, 2], [10.52, 20], [10.53, 46],
                                                [10.54, 5], [10.55, 2]])
                for key, expected in dict(inner=230/divisor, outer=120/divisor, pe=15.01, pb=3.45,
                                          ratio=1.06, limitUp=11, limitDown=9,
                                          cap=712373000000, floatCap=641606000000).items():
                    self.assertEqual(tick[key], expected, key)

    def test_depth_empty_levels_and_optional_fields(self):
        source = sample()
        qt = source["data"]["sz000333"]["qt"]["sz000333"]
        qt[7:9] = ["0", "350"]
        qt[9:19] = "0 0 -- 22 10.47 0 10.46 7 10.45 -".split()
        qt[39] = "-1.53"
        qt[44:50] = "N/A 0 -- - 0 nan".split()
        tick = intraday._parse("000333", DAY, source)
        empty = [None, None]
        self.assertEqual(tick["bids"], [empty, empty, empty, [10.46, 7], empty])
        self.assertEqual(tick["asks"], [empty] * 5)
        self.assertEqual(tick["outer"], 0)
        self.assertEqual(tick["pe"], -1.53)
        for key in ("pb", "cap", "floatCap", "limitUp", "limitDown", "ratio"):
            self.assertIsNone(tick[key], key)

    def test_share_units_and_cumulative_price(self):
        for code, unit in [("000333", 1), ("300453", 1), ("600036", 1),
                           ("688018", 100), ("920001", 1)]:
            with self.subTest(code=code):
                result = intraday._parse(code, DAY, sample(code, unit == 100))
                self.assertEqual(result["points"], [
                    ["09:30", 10, 200 / unit, 10],
                    ["09:31", 10.5, 150 / unit, 10.2143],
                ])
                self.assertEqual(result["time"], "09:31")
                self.assertEqual(result["amount"], 357500 / unit)
                self.assertEqual(result["volume"], 350 / unit)
                self.assertEqual(result["delta"], .5)
                self.assertEqual(result["bid"], 10.49)
                self.assertEqual(result["ask"], 10.51)
                self.assertEqual(result["turnover"], 2.81)
                self.assertIsNone(result["lot"])
                self.assertIsNone(result["speed"])

    def test_absent_amount_and_no_order(self):
        source = sample("920001")
        node = source["data"]["bj920001"]
        node["data"]["data"] = ["0930 10 200", "0931 10.5 350"]
        qt = node["qt"]["bj920001"]
        qt[9], qt[19], qt[35], qt[38] = "0", "-", "", ""
        result = intraday._parse("920001", DAY, source)
        for key in ["amount", "turnover", "bid", "ask"]:
            self.assertIsNone(result[key])
        self.assertTrue(all(r[-1] is None for r in result["points"]))

    def test_reject_bad_quote_or_missing_minutes(self):
        for pos, value in [(2, "000001"), (3, "10.20"), (4, "9.90"), (6, "349"),
                           (30, "20261229093100"), (30, "20261230151000"), (30, "20261230103500")]:
            with self.subTest(field=pos, value=value), self.assertRaises(ValueError):
                source = sample()
                source["data"]["sz000333"]["qt"]["sz000333"][pos] = value
                intraday._parse("000333", DAY, source)
        for row in ["0930 10.5 350", "0932 10.5 350", "0931 10.5 100", "0931 10 350"]:
            with self.subTest(row=row), self.assertRaises(ValueError):
                source = sample()
                source["data"]["sz000333"]["data"]["data"][1] = row
                intraday._parse("000333", DAY, source)

    def test_price_and_previous_close_must_agree_with_daily(self):
        for prev, last in [(10, 11), (11, 10.5)]:
            daily = [["2026-12-29", 10, 11, 10, prev, 110], [DAY, 10, 11, 10, last, 350]]
            ref = {"code": "000333", "asOf": DAY, "daily": daily, "quoteTime": DAY + "T09:31:43"}
            with self.assertRaises(ValueError):
                intraday._parse("000333", DAY, sample(), ref)

    def test_lunch_and_after_close_are_ignored(self):
        rows = [f"{t} 10 {i} {i * 1000}" for i, t in enumerate(intraday.SLOTS, 1)]
        rows.insert(121, "1300 10 121 121000")
        rows.append("1506 10 271 271000")
        points, volume = intraday._minutes(rows, 1)
        self.assertEqual(len(points), 241)
        self.assertEqual(points[120][0], "11:30")
        self.assertEqual(points[121][0], "13:01")
        self.assertEqual(points[-1], ["15:00", 10, 1, 10])
        self.assertEqual(volume, 241)

    def test_later_intraday_quote_can_move(self):
        daily = [["2026-12-29", 10, 11, 10, 10, 110], [DAY, 10, 10, 10, 10, 200]]
        ref = {"code": "000333", "asOf": DAY, "daily": daily, "quoteTime": DAY + "T09:30:25"}
        self.assertEqual(intraday._parse("000333", DAY, sample(), ref)["points"][-1][1], 10.5)
        ref["quoteTime"] = DAY + "T09:37:56"
        with self.assertRaises(ValueError):
            intraday._parse("000333", DAY, sample(), ref)


class CacheTests(unittest.TestCase):
    def test_network_failure_does_not_substitute_an_old_chart(self):
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(intraday, "CACHE", Path(folder)), \
                patch.object(intraday, "QUOTES", Path(folder) / "quotes"), \
                patch.object(intraday.time, "sleep"), \
                patch.object(intraday, "_request", return_value=json.dumps(sample()).encode()) as request:
            cached = intraday.fetch_intraday(["000333"], DAY, log=None)
            self.assertIn("000333", cached)
            request.side_effect = OSError("offline")
            self.assertEqual(intraday.fetch_intraday(["000333"], DAY, log=None), cached)
            self.assertEqual(request.call_count, 1)
            self.assertEqual(intraday.fetch_intraday(["000333"], "2026-12-31", log=None), {})
            self.assertEqual(intraday.fetch_intraday(["000333"], DAY, refresh=True, log=None), {})
            self.assertEqual(intraday.fetch_intraday(["000333"], DAY, log=None), cached)

    @unittest.skipUnless((intraday.ROOT / "last.json").exists(), "无本机筛选记录")
    def test_cached_chart_union(self):
        record = json.loads((intraday.ROOT / "last.json").read_bytes())
        day = record["date"]
        codes = sorted(set(record["hits"]) | set(record["risingHits"]))
        if not (intraday.CACHE / day).exists():
            self.skipTest("当日暂无本机分时缓存")
        with patch.object(intraday, "_request", side_effect=AssertionError("分时缓存未通过")):
            result = intraday.fetch_intraday(codes, day, log=None)
        self.assertEqual(sorted(result), codes)
        for code, item in result.items():
            daily = json.loads((intraday.QUOTES / f"{code}.json").read_bytes())["daily"]
            payload = json.loads((intraday.CACHE / day / f"{code}.json").read_bytes())
            symbol = intraday._symbol(code)
            qt = payload["data"][symbol]["qt"][symbol]
            self.assertEqual(len(item["bids"]), 5)
            self.assertEqual(len(item["asks"]), 5)
            if day == DAY:
                # 委差为整手，内外盘均按手取整时可能与总成交量相差一手。
                buy = sum(v or 0 for _, v in item["bids"])
                sell = sum(v or 0 for _, v in item["asks"])
                self.assertEqual(buy - sell, int(qt[50]), code)
                self.assertAlmostEqual(item["outer"] + item["inner"], item["volume"], delta=1)
                self.assertAlmostEqual(item["floatCap"], int(qt[72]) * float(qt[3]), delta=500_000)
                self.assertAlmostEqual(item["cap"], int(qt[73]) * float(qt[3]), delta=500_000)
                if item["time"] >= "15:00":
                    ratio = daily[-1][5] * 5 / sum(row[5] for row in daily[-6:-1])
                    self.assertAlmostEqual(item["ratio"], ratio, delta=.01)
            points = item["points"]
            self.assertEqual(item["date"], day)
            self.assertEqual(daily[-1][4], points[-1][1])
            self.assertAlmostEqual(math.fsum(row[2] for row in points), item["volume"])
            if item["time"] >= "15:00":
                self.assertEqual(len(points), 241)
                self.assertEqual(points[-1][0], "15:00")
                self.assertEqual(daily[-1][5], item["volume"])


if __name__ == "__main__":
    unittest.main()
