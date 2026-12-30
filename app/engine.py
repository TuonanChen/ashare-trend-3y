"""两种独立的均线规则共用四份年报。金额换算成分，均线仅在显示时舍入。"""
from decimal import Decimal
from collections import Counter

DAY = (20, 60, 120, 250)
MONTH = (20, 30, 60, 90)
SCALE = 1000000


def integer(value, scale):
    x = Decimal(str(value)) * scale
    if not x.is_finite() or x != x.to_integral_value() or abs(x) > 2**53-1:
        raise ValueError(f"不支持的数据精度或范围：{value}")
    return int(x)


def increasing(profits):
    return (len(profits) >= 4 and None not in profits[-4:] and
            all(a < b for a, b in zip(profits[-4:], profits[-3:])))


def candidates(finance):
    years = finance["years"]
    if len(years) < 4 or years != list(range(years[0], years[-1]+1)):
        raise ValueError("年报年份不连续，无法比较最近四年。")
    stocks, codes = {}, []
    for code, row in finance["stocks"].items():
        amounts = [row["profits"].get(str(year)) for year in years]
        profits = [None if v is None else integer(v, 100) for v in amounts]
        if increasing(profits):
            codes.append(code)
        stocks[code] = [row["name"], row.get("industry", ""), profits]
    return stocks, sorted(codes)


def averages(values, periods):
    if len(values) < periods[-1]:
        return False, []
    units = [integer(v, SCALE) for v in values[-periods[-1]:]]
    sums = [sum(units[-n:]) for n in periods]
    passed = all(a*q > b*p for a,b,p,q in zip(sums, sums[1:], periods, periods[1:]))
    return passed, [a / (p*SCALE) for a,p in zip(sums, periods)]


def rising(values, periods):
    """相邻两根有效 K 线的同周期简单均线之差为 (新收盘价 - 移出价) / 周期。"""
    if len(values) < periods[-1] + 1:
        return False
    latest = integer(values[-1], SCALE)
    return all(latest > integer(values[-p-1], SCALE) for p in periods)


def screen(finance, stocks, codes, quotes):
    valid = [q for c in codes if (q := quotes.get(c)) and q.get("asOf") and not q.get("error")]
    if not valid or len(valid) < len(codes) * 0.97:
        raise RuntimeError("未能完整取得行情，保留原网页。")
    date, n = Counter(q["asOf"] for q in valid).most_common(1)[0]
    if n < len(codes)*0.97:
        raise RuntimeError("本轮行情的交易日期不一致，已停止更新。")
    stamps = [q["quoteTime"][11:16] for q in valid if q["asOf"] == date]
    if min(stamps) < "15:00" <= max(stamps):
        raise RuntimeError("本次下载跨越收盘时刻，请重新更新，以免混用盘中和收盘价。")
    payload = dict(date=date, time=min(stamps), years=finance["years"], stocks=stocks,
                   asOf=finance["asOf"], quotes={}, hits=[], risingHits=[], missing=[])
    for code in codes:
        q = quotes.get(code, {})
        if q.get("error") or q.get("asOf") != date:
            payload["missing"].append(code)
            continue
        d, m = q["daily"], q["monthly"]
        if not d or not m or date != d[-1][0] or date != m[-1][0] or d[-1][4] != m[-1][4]:
            payload["missing"].append(code)
            continue
        dc = [r[4] for r in d[-DAY[-1]-1:]]
        mc = [r[4] for r in m[-MONTH[-1]-1:]]
        day_ok, _ = averages(dc, DAY)
        month_ok, _ = averages(mc, MONTH)
        aligned = day_ok and month_ok
        up = rising(dc, DAY) and rising(mc, MONTH)
        if aligned:
            payload["hits"].append(code)
        if up:
            payload["risingHits"].append(code)
        if aligned or up:
            payload["quotes"][code] = dict(daily=d, monthly=m, change=q.get("changePct"))
        else:
            payload["quotes"][code] = dict(d=dc, m=mc)
    if len(payload["missing"]) > len(codes)*0.03:
        raise RuntimeError("本轮有效数据不足，保留上一次网页。")
    return payload
