"""运行 python -B -m unittest discover -s app -p test_engine.py，无需联网。"""

from decimal import Decimal
import json
from pathlib import Path
import unittest

from engine import DAY, MONTH, averages, candidates, rising, screen


DATE = "2026-12-30"
CACHE = Path(__file__).resolve().parents[1] / "cache"


def reports(by_code, years=(2022, 2023, 2024, 2025)):
    return {
        "years": list(years), "asOf": DATE,
        "stocks": {
            code: {"name": code, "profits": dict(zip(map(str, years), amounts))}
            for code, amounts in by_code.items()
        },
    }


def quote(day=True, month=True):
    # 只改最后一根之前的收盘价，使两个周期末价始终一致。
    def bars(count, bullish):
        closes = [9 if bullish else 10] * (count - 1) + [10]
        return [[DATE, x, x, x, x, 100] for x in closes]
    return {
        "asOf": DATE, "quoteTime": DATE + "T15:10:00",
        "daily": bars(250, day), "monthly": bars(90, month),
    }


def run_screen(finance, quotes):
    return screen(finance, *candidates(finance), quotes)


class AnnualProfitTests(unittest.TestCase):
    def test_exactly_three_year_on_year_increases(self):
        finance = reports({
            "000001": [-4, -3, -2, -1],
            "000002": [-2, -1, 0, 1],
            "000003": [0.01, 0.02, 0.03, 0.04],
            "000004": [4, 2, 3, 4],  # 只有最近三份递增
            "000005": [1, 1, 3, 4],
            "000006": [1, 2, 2, 4],
            "000007": [1, 2, 3, 3],
            "000008": [1, 3, 2, 4],
            "000009": [1, 2, 4, 3],
        })
        stocks, codes = candidates(finance)
        self.assertEqual(codes, ["000001", "000002", "000003"])
        self.assertEqual(stocks["000003"][2], [1, 2, 3, 4])

    def test_years_cannot_be_skipped(self):
        for years in [(2023, 2024, 2025), (2021, 2022, 2024, 2025),
                      (2022, 2023, 2023, 2025)]:
            with self.subTest(years=years), self.assertRaises(ValueError):
                candidates(reports({"000001": [1, 2, 3, 4]}, years))

    def test_missing_recent_year_cannot_be_replaced_by_earlier_profit(self):
        finance = reports({
            "000001": [0, 1, 2, 3, 4],
            "000002": [0, 1, None, 3, 4],
            "000003": [0, 1, 2, 3],
            "000004": [None, 1, 2, 3, 4],
            "000005": [10, 1, 2, 3, 4],
        }, range(2021, 2026))
        del finance["stocks"]["000001"]["profits"]["2024"]
        self.assertEqual(candidates(finance)[1], ["000004", "000005"])


class MovingAverageTests(unittest.TestCase):
    def test_periods_and_denominators(self):
        self.assertEqual(DAY, (20, 60, 120, 250))
        self.assertEqual(MONTH, (20, 30, 60, 90))
        for periods in (DAY, MONTH):
            # 各窗口和随窗口变长而增加，除以各自根数后均值严格下降。
            values = [9999] + [10] * (periods[-1] - 1) + [20]
            passed, means = averages(values, periods)
            self.assertTrue(passed)
            for mean, n in zip(means, periods):
                self.assertAlmostEqual(mean, 10 + 10 / n)
            self.assertEqual(averages(values[2:], periods), (False, []))

    def test_any_equal_or_inverted_pair_fails(self):
        for periods in (DAY, MONTH):
            for index in range(3):
                for delta in (0, 1):
                    with self.subTest(periods=periods, index=index, delta=delta):
                        target = [24, 22, 20, 18]
                        target[index + 1] = target[index] + delta
                        values = [1] * periods[-1]
                        for n, mean in zip(periods, target):
                            values[-n] += n * mean - sum(values[-n:])
                        passed, means = averages(values, periods)
                        self.assertEqual(means, target)
                        self.assertFalse(passed)

    def test_strict_order_before_rounding(self):
        for periods in (DAY, MONTH):
            passed, means = averages([10] * (periods[-1] - 1) + [10.001], periods)
            self.assertEqual({f"{x:.2f}" for x in means}, {"10.00"})
            self.assertTrue(passed)

    def test_all_four_slopes_can_be_negative(self):
        for periods in (DAY, MONTH):
            values = list(range(1, periods[-1] + 1)) + [0.5]
            _, previous = averages(values[:-1], periods)
            passed, current = averages(values, periods)
            self.assertTrue(all(new < old for new, old in zip(current, previous)))
            self.assertTrue(passed)
            self.assertFalse(rising(values, periods))

    def test_rising_needs_one_more_valid_bar_than_alignment(self):
        for periods in (DAY, MONTH):
            values = [10] * periods[-1] + [10.001]
            self.assertTrue(averages(values[1:], periods)[0])
            self.assertFalse(rising(values[1:], periods))
            self.assertTrue(rising(values, periods))
            self.assertTrue(rising([5000] + values, periods))
            _, previous = averages(values[:-1], periods)
            _, now = averages(values, periods)
            self.assertTrue(all(f"{a:.2f}" == f"{b:.2f}" for a, b in zip(previous, now)))

    def test_any_flat_or_falling_average_blocks_rising(self):
        for periods in (DAY, MONTH):
            for n in periods:
                for outgoing in (10, 10.001):
                    with self.subTest(periods=periods, n=n, outgoing=outgoing):
                        values = [9] * periods[-1] + [10]
                        values[-n-1] = outgoing
                        self.assertFalse(rising(values, periods))

    def test_rising_does_not_require_alignment_or_a_higher_last_close(self):
        for periods in (DAY, MONTH):
            values = [9] * periods[-1] + [10]
            values[-2] = 11
            values[-26] = 100
            self.assertFalse(averages(values, periods)[0])
            self.assertTrue(rising(values, periods))


class ScreenTests(unittest.TestCase):
    def test_only_the_intersection_passes(self):
        finance = reports({str(i): [-3, -2, -1, 0] for i in range(7)})
        finance["stocks"]["0"]["profits"]["2022"] = 1
        quotes = {str(i): quote() for i in range(7)}
        quotes["1"] = quote(day=False)
        quotes["2"] = quote(month=False)
        quotes["3"] = quote(day=False, month=False)
        quotes["4"]["monthly"].pop(0)
        quotes["5"]["daily"].pop(0)
        data = run_screen(finance, quotes)
        self.assertEqual(data["hits"], ["6"])
        self.assertEqual(data["risingHits"], [])
        self.assertEqual(data["missing"], [])
        self.assertNotIn("0", data["quotes"])

    def test_mode_independence_and_full_chart_union(self):
        finance = reports({str(i): [-4, -3, -2, -1] for i in range(7)})
        finance["stocks"]["0"]["profits"]["2022"] = -3
        quotes = {str(i): quote() for i in range(7)}
        for q in quotes.values():
            for key in ("daily", "monthly"):
                q[key][:0] = [[DATE, 9, 9, 9, 9, 100] for _ in range(10)]
        # 1 只满足排列，2 只满足上升，3 两者都满足，4、5 各有一组均线持平。
        quotes["1"]["daily"][-251][4] = 10
        quotes["2"]["monthly"][-26][4] = 100
        quotes["4"]["daily"][-21][4] = 10
        quotes["4"]["monthly"][-26][4] = 100
        quotes["5"]["monthly"][-91][4] = 10
        for key in ("daily", "monthly"):
            for row in quotes["6"][key]:
                row[4] = 10
        result = run_screen(finance, quotes)
        self.assertEqual(result["hits"], ["1", "3", "5"])
        self.assertEqual(result["risingHits"], ["2", "3"])
        self.assertNotIn("0", result["quotes"])
        for code in ("1", "2", "3", "5"):
            for key in ("daily", "monthly"):
                self.assertEqual(result["quotes"][code][key], quotes[code][key])
        for code in ("4", "6"):
            self.assertEqual(len(result["quotes"][code]["d"]), 251)
            self.assertEqual(len(result["quotes"][code]["m"]), 91)

    def test_missing_fraction_uses_candidate_count(self):
        finance = reports({str(i): [1, 2, 3, 4] if i < 100 else [4, 3, 2, 1]
                           for i in range(200)})
        valid = quote()
        quotes = {str(i): valid for i in range(100)}
        del quotes["0"]
        quotes["1"] = {**valid, "asOf": "2026-12-29"}
        quotes["2"] = quote()
        quotes["2"]["monthly"][-1][4] += 1
        result = run_screen(finance, quotes)
        self.assertEqual(result["missing"], ["0", "1", "2"])
        self.assertEqual(len(result["hits"]), 97)
        quotes["3"] = {"error": "网络异常"}
        with self.assertRaises(RuntimeError):
            run_screen(finance, quotes)

    def test_mixed_intraday_and_close_are_not_combined(self):
        finance = reports({"0": [1, 2, 3, 4], "1": [1, 2, 3, 4]})
        quotes = {"0": quote(), "1": quote()}
        quotes["0"]["quoteTime"] = DATE + "T14:59:59"
        with self.assertRaises(RuntimeError):
            run_screen(finance, quotes)


class CachedMarketTests(unittest.TestCase):
    @unittest.skipUnless((CACHE / "profit.json").exists() and (CACHE / "quotes").is_dir(),
                         "无本机缓存，跳过全市场复核")
    def test_against_independent_decimal_calculation(self):
        # 直接以原始金额和逐根收盘价的十进制均值复算，无需联网或写入缓存。
        finance = json.loads((CACHE / "profit.json").read_bytes(), parse_float=Decimal)
        years = [str(y) for y in range(finance["years"][-1] - 3, finance["years"][-1] + 1)]
        expected = []
        for code, item in finance["stocks"].items():
            a, b, c, d = (item["profits"].get(y) for y in years)
            if None not in (a, b, c, d) and a < b < c < d:
                expected.append(code)
        stocks, codes = candidates(finance)
        self.assertEqual(codes, sorted(expected))
        quotes = {}
        for code in codes:
            path = CACHE / "quotes" / f"{code}.json"
            if path.exists():
                quotes[code] = json.loads(path.read_bytes())
        data = screen(finance, stocks, codes, quotes)

        def verify(rows, periods):
            if len(rows) < max(periods):
                return False, False
            closes = [Decimal(str(r[4])) for r in rows[-max(periods)-1:]]
            now = [sum(closes[-n:]) / n for n in periods]
            a, b, c, d = now
            aligned = a > b > c > d
            if len(closes) == max(periods):
                return aligned, False
            previous = [sum(closes[-n-1:-1]) / n for n in periods]
            return aligned, all(x > y for x, y in zip(now, previous))

        hits, rising_hits = [], []
        for code, q in quotes.items():
            if q["asOf"] != data["date"] or q.get("error"):
                continue
            self.assertNotIn(code, data["missing"])
            day, day_up = verify(q["daily"], (20, 60, 120, 250))
            month, month_up = verify(q["monthly"], (20, 30, 60, 90))
            if day and month:
                hits.append(code)
            if day_up and month_up:
                rising_hits.append(code)
        self.assertEqual(data["hits"], hits)
        self.assertEqual(data["risingHits"], rising_hits)
        full = {c for c, q in data["quotes"].items() if "daily" in q and "monthly" in q}
        self.assertEqual(full, set(hits) | set(rising_hits))


if __name__ == "__main__":
    unittest.main()
