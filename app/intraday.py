"""腾讯 A 股分时与报价。日内成交量以手计，金额以元计，价格以元/股计。"""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import gzip
import http.client
import json
import math
import os
from pathlib import Path
import re
import threading
import time


ROOT = Path(__file__).resolve().parents[1] / "cache"
CACHE = ROOT / "intraday"
QUOTES = ROOT / "quotes"
SLOTS = tuple(f"{m // 60:02}{m % 60:02}" for m in (
    *range(9 * 60 + 30, 11 * 60 + 31), *range(13 * 60 + 1, 15 * 60 + 1)
))
_worker = threading.local()
_ERRORS = (OSError, http.client.HTTPException, ValueError, TypeError, IndexError,
           KeyError, AttributeError, OverflowError, EOFError)


def _symbol(code):
    if not re.fullmatch(r"(?:00|30|60|68|92)[0-9]{4}", code):
        raise ValueError(f"非沪深北 A 股代码 {code!r}")
    return ("sh" if code[0] == "6" else "bj" if code[0] == "9" else "sz") + code


def _request(code):
    conn = getattr(_worker, "conn", None)
    if conn is None:
        conn = _worker.conn = http.client.HTTPSConnection("web.ifzq.gtimg.cn", timeout=8)
    try:
        time.sleep(0.1)
        path = "/appstock/app/minute/query?code=" + _symbol(code)
        conn.request("GET", path, headers={"Accept-Encoding": "gzip", "User-Agent": "Mozilla/5.0"})
        response = conn.getresponse()
        raw = response.read()
        if response.status != 200:
            raise ValueError(f"腾讯分时 HTTP {response.status}")
        return gzip.decompress(raw) if raw.startswith(b"\x1f\x8b") else raw
    except Exception:
        conn.close()
        raise


def _number(value):
    if value is None or str(value).strip() in {"", "-", "--", "N/A", "null"}:
        return None
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("无效行情数值")
    return number


def _positive(value):
    number = _number(value)
    return number if number is not None and number > 0 else None


def _market(qt, unit):
    """五档委托量以手计。科创板只将成交量、内外盘的股数换算成手。"""
    def number(index):
        try:
            return _number(qt[index])
        except (IndexError, ValueError, TypeError, OverflowError):
            return None

    def positive(index):
        n = number(index)
        return n if n is not None and n > 0 else None

    def book(start):
        levels = []
        for i in range(start, start + 10, 2):
            price, size = positive(i), positive(i + 1)
            levels.append([price, size] if price and size else [None, None])
        return levels

    def traded(index):
        n = number(index)
        return n / unit if n is not None and n >= 0 else None

    def value(index):
        # 44、45 为流通市值、总市值，原始单位为亿元。
        n = positive(index)
        return round(n * 100_000_000) if n is not None else None

    # 39 是按过去四季归母净利润计算的市盈率，52、53 分属其他口径。
    return dict(bids=book(9), asks=book(19), high=positive(33), low=positive(34),
                limitUp=positive(47), limitDown=positive(48),
                pe=number(39) or None, pb=number(46) or None,
                cap=value(45), floatCap=value(44), outer=traded(7), inner=traded(8),
                ratio=positive(49))


def _minutes(rows, unit):
    points = []
    last_volume = 0
    for row in rows:
        fields = row.split()
        t = fields[0]
        # 13:00 是上午收盘的重复点，15:00 后固定价格交易与正常竞价分开。
        if not ("0930" <= t <= "1130" or "1300" < t <= "1500"):
            continue
        if len(points) == len(SLOTS) or t != SLOTS[len(points)]:
            raise ValueError("分时时间缺失或重复")
        price = _positive(fields[1])
        volume = int(fields[2])
        if price is None or volume < last_volume:
            raise ValueError("无效的分时价格或累计量")
        amount = _positive(fields[3]) if len(fields) > 3 else None
        avg = round(amount * unit / (100 * volume), 4) if amount and volume else None
        traded = (volume - last_volume) / unit
        points.append([t[:2] + ":" + t[2:], price, traded, avg])
        last_volume = volume
    if not points:
        raise ValueError("无交易时段分时")
    return points, last_volume


def _parse(code, date, payload, reference=None):
    symbol = _symbol(code)
    node = payload["data"][symbol]
    qt = node["qt"][symbol]
    stamp = datetime.strptime(qt[30], "%Y%m%d%H%M%S")
    if (payload["code"] != 0 or qt[2] != code or stamp.date().isoformat() != date
            or node["data"]["date"] != date.replace("-", "") or stamp.weekday() > 4):
        raise ValueError("分时日期或证券代码不符")
    last, prev = _positive(qt[3]), _positive(qt[4])
    delta = _number(qt[31])
    if last is None or prev is None or (delta is not None and abs(last - prev - delta) > .005):
        raise ValueError("最新价、昨收或涨跌额异常")
    unit = 100 if code.startswith("688") else 1
    points, raw_volume = _minutes(node["data"]["data"], unit)
    volume = int(qt[6]) / unit
    if volume <= 0 or points[-1][1] != last or raw_volume != int(qt[6]):
        raise ValueError("分时末笔价格或累计量与报价不符")
    if stamp.hour >= 15 and points[-1][0] != "15:00":
        raise ValueError("分时未包含收盘")
    if stamp.hour < 15:
        # 行情源有时把正在形成的一分钟标记为下一分钟。只容许一个槽位的时差。
        now = stamp.strftime("%H%M")
        elapsed = sum(t <= now for t in SLOTS)
        if not elapsed or abs(elapsed - len(points)) > 1:
            raise ValueError("分时与报价时间不符")
    if reference is not None:
        bars = reference["daily"]
        if (reference["code"] != code or reference["asOf"] != date or bars[-1][0] != date
                or len(bars) > 1 and abs(bars[-2][4] - prev) > .005):
            raise ValueError("日线与分时的日期或昨收不符")
        if reference["quoteTime"][11:16] >= "15:00":
            if stamp.hour < 15 or bars[-1][5] != volume or bars[-1][4] != last:
                raise ValueError("日线与分时收盘量价不符")
        elif stamp.isoformat(timespec="seconds") < reference["quoteTime"] or volume < bars[-1][5]:
            raise ValueError("分时早于日线快照")
        elif volume == bars[-1][5] and bars[-1][4] != last:
            raise ValueError("同一成交量的日线与分时末价不同")

    def field(index):
        return qt[index] if index < len(qt) else None

    # 报价字段 35 为“现价/原始总量/成交额元”，57 为万元。分时均价按各时点累计额算。
    parts = str(field(35)).split("/")
    amount = _positive(parts[2]) if len(parts) == 3 else None
    if amount is None:
        wan = _positive(field(57))
        amount = round(wan * 10000, 2) if wan else None
    turnover = _number(field(38))
    if amount and not last / 3 <= amount / (volume * 100) <= last * 3:
        raise ValueError("成交额与总量单位不符")
    if turnover is not None and turnover < 0:
        raise ValueError("换手率异常")
    # 59 是盘后成交量，不能充当现手。涨速也不以其他周期涨幅代替。
    return dict(date=date, time=stamp.strftime("%H:%M"), prev=prev, volume=volume,
                amount=amount, lot=None, bid=_positive(qt[9]), ask=_positive(qt[19]),
                turnover=turnover, delta=delta, speed=None, points=points, **_market(qt, unit))


def _fetch(code, date, refresh):
    path = CACHE / date / f"{code}.json"
    quote_path = QUOTES / f"{code}.json"
    try:
        reference = json.loads(quote_path.read_bytes()) if quote_path.exists() else None
    except _ERRORS:
        return None, "日线缓存不可读"
    if path.exists() and not refresh:
        try:
            return _parse(code, date, json.loads(path.read_bytes()), reference), None
        except _ERRORS:
            pass
    for attempt in range(3):
        try:
            if attempt:
                time.sleep(0.5 * attempt)
            raw = _request(code)
            result = _parse(code, date, json.loads(raw), reference)
            tmp = path.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
            tmp.write_bytes(raw)
            tmp.replace(path)
            return result, None
        except _ERRORS as exc:
            error = str(exc)[:100]
    return None, error


def fetch_intraday(codes, date, refresh=False, log=print):
    """按指定交易日取数。强制更新失败不回退，未核实的证券不在返回字典内。"""
    stamp = datetime.strptime(date, "%Y-%m-%d")
    if stamp.date().isoformat() != date or stamp.weekday() > 4:
        raise ValueError("交易日期无效")
    unique = list(dict.fromkeys(codes))
    for code in unique:
        _symbol(code)
    (CACHE / date).mkdir(parents=True, exist_ok=True)
    result = {}
    with ThreadPoolExecutor(max_workers=5) as pool:
        jobs = {code: pool.submit(_fetch, code, date, refresh) for code in unique}
        for code, job in jobs.items():
            item, error = job.result()
            if item is not None:
                result[code] = item
            elif log:
                log(f"{code} 分时待核 {error}")
    if log:
        log(f"{date} 腾讯分时与报价已核对 {len(result)}/{len(unique)} 只")
    return result
