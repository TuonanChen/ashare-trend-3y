"""运行 python -B -m unittest discover -s app -p test_periods.py。离线测试。"""

import json
import math
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import periods


DAY = "2026-12-30"


def bars(date="20261230"):
    return [[date + t, "12", "13", "15", "10", "150"] for t in periods.ENDS]


def minutes(date="20261230"):
    rows = [f"{t} 10 {n} {1000*n}" for n, t in enumerate(periods.SLOTS, 1)]
    return {"date": date, "prec": "9.50", "data": rows}


class ReadingTests(unittest.TestCase):
    def test_exact_five_minute_fields_and_units(self):
        data = periods._candles(bars(), 100, DAY, True)
        self.assertEqual(len(data), 48)
        self.assertEqual(data[0], [DAY + " 09:35", 12, 15, 10, 13, 1.5])
        self.assertEqual(data[23][0], DAY + " 11:30")
        self.assertEqual(data[24][0], DAY + " 13:05")
        self.assertEqual(data[-1][0], DAY + " 15:00")
        self.assertEqual(periods._candles(bars(), 1, DAY, True)[0][5], 150)

    def test_invalid_or_incomplete_candles_rejected(self):
        for rows in [bars()[:-1], bars()[1:], bars()[:2] + bars()[1:], bars("20261229")]:
            with self.assertRaises(ValueError):
                periods._candles(rows, 1, DAY, True)
        for key, value in [(0, "202612300938"), (1, "16"), (2, "NaN"), (5, "-1")]:
            rows = bars()
            rows[0][key] = value
            with self.subTest(field=key), self.assertRaises(ValueError):
                periods._candles(rows, 1, DAY, True)

    def test_intraday_five_days_no_extra_previous_afternoon(self):
        rows = bars("20261223")[-40:]
        for day in ("20261224", "20261225", "20261228", "20261229"):
            rows.extend(bars(day))
        rows.extend(bars()[:8])
        data = periods._candles(rows, 1, DAY, False)
        self.assertEqual(len(data), 4 * 48 + 8)
        self.assertEqual(data[0][0], "2026-12-24 09:35")
        self.assertEqual(data[-1][0], DAY + " 10:10")

    def test_days_in_chronological_order_without_lunch_or_after_hours(self):
        rows = [minutes("20261230"), minutes("20261229")]
        rows[0]["data"].insert(121, "1300 10 121 121000")
        rows[0]["data"].append("1506 10 500 500000")
        days = periods._days(rows, 1, DAY, True)
        self.assertEqual([d["date"] for d in days], ["2026-12-29", DAY])
        self.assertEqual(days[-1]["prev"], 9.5)
        self.assertEqual(len(days[-1]["points"]), 241)
        self.assertEqual(days[-1]["points"][-1], ["15:00", 10, 1, 10])
        rows[0]["data"].pop(10)
        with self.assertRaises(ValueError):
            periods._days(rows, 1, DAY, True)

    def test_close_and_volume_must_match_daily(self):
        ref = {"quoteTime": DAY + "T15:15:00", "daily": [[DAY, 12, 16, 9, 13, 7201]]}
        self.assertEqual(len(periods._read("m5", bars(), 1, DAY, ref)), 48)
        for close, volume in [(12, 7201), (13, 720100)]:
            ref["daily"][0][4:] = [close, volume]
            with self.assertRaises(ValueError):
                periods._read("m5", bars(), 1, DAY, ref)


class CacheTests(unittest.TestCase):
    def test_no_invented_candles_or_old_days_on_failure(self):
        def partial_source(code, date, kind):
            if kind == "days":
                return [minutes()]
            raise OSError("无分钟 K 线")

        with tempfile.TemporaryDirectory() as folder, \
                patch.object(periods, "CACHE", Path(folder)), \
                patch.object(periods, "QUOTES", Path(folder) / "quotes"), \
                patch.object(periods.time, "sleep"), \
                patch.object(periods, "_request", side_effect=partial_source):
            result = periods.fetch_periods(["000333"], DAY)
            self.assertEqual(list(result["000333"]), ["days"])
            self.assertEqual(periods.fetch_periods(["000333"], "2026-12-31"), {})

    @unittest.skipUnless((periods.ROOT / "last.json").exists(), "无本机筛选记录")
    def test_local_snapshots(self):
        last = json.loads((periods.ROOT / "last.json").read_bytes())
        day = last["date"]
        if not (periods.CACHE / day).exists() or last["time"] < "15:00":
            self.skipTest("暂无收盘期次缓存")
        codes = sorted(set(last["hits"]) | set(last["risingHits"]))
        with patch.object(periods, "_request", side_effect=AssertionError("缓存缺失或校验失败")):
            result = periods.fetch_periods(codes, day)
        self.assertEqual(sorted(result), codes)
        for code, bundle in result.items():
            self.assertEqual(len(bundle["days"]), 5, code)
            self.assertEqual(len(bundle["m5"]), 240, code)
            for i, block in enumerate(bundle["days"]):
                candles = bundle["m5"][i * 48:(i + 1) * 48]
                points = block["points"]
                self.assertEqual(len(points), 241)
                self.assertLessEqual(abs(math.fsum(b[5] for b in candles)
                                         - math.fsum(p[2] for p in points)), 25)
                for candle, point in zip(candles, points[5::5]):
                    self.assertEqual(candle[0], block["date"] + " " + point[0])
                    self.assertEqual(candle[4], point[1], f"{code} {candle[0]}")


if __name__ == "__main__":
    unittest.main()
