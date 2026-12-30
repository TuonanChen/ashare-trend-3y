"""最近五个交易日的分时及原始 5 分钟 K 线。分钟价格不复权，量以手计。"""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from functools import lru_cache
import gzip
import http.client
import json
import math
import os
from pathlib import Path
import threading
import time

if __package__:
    from .intraday import SLOTS, _minutes, _symbol
else:
    from intraday import SLOTS, _minutes, _symbol


ROOT = Path(__file__).resolve().parents[1] / "cache"
CACHE = ROOT / "periods"
QUOTES = ROOT / "quotes"
ENDS = SLOTS[5::5]  # 09:35 … 11:30，13:05 … 15:00
_worker = threading.local()
_ERRORS = (OSError, http.client.HTTPException, ValueError, TypeError, IndexError,
           KeyError, AttributeError, OverflowError, EOFError)


def _request(code, date, kind):
    symbol = _symbol(code)
    if kind == "m5":
        path = f"kline/mkline?param={symbol},m5,,240"
    else:
        path = f"day/query?code={symbol}"
    conn = getattr(_worker, "conn", None)
    if conn is None:
        conn = _worker.conn = http.client.HTTPSConnection("ifzq.gtimg.cn", timeout=8)
    try:
        time.sleep(0.1)
        conn.request("GET", "/appstock/app/" + path,
                     headers={"Accept-Encoding": "gzip", "User-Agent": "Mozilla/5.0"})
        response = conn.getresponse()
        raw = response.read()
        if response.status != 200:
            raise ValueError(f"腾讯行情 HTTP {response.status}")
        payload = json.loads(gzip.decompress(raw) if raw.startswith(b"\x1f\x8b") else raw)
        node = payload["data"][symbol]
        qt = node["qt"][symbol]
        if payload["code"] != 0 or qt[2] != code or qt[30][:8] != date.replace("-", ""):
            raise ValueError("代码或交易日期不符")
        return node["m5" if kind == "m5" else "data"]
    except Exception:
        conn.close()
        raise


@lru_cache(maxsize=32)
def _iso_day(value):
    day = datetime.strptime(value, "%Y%m%d")
    if day.weekday() > 4 or day.strftime("%Y%m%d") != value:
        raise ValueError("无效交易日期")
    return day.date().isoformat()


def _days(rows, unit, date, closed):
    by_day = {}
    for block in rows:
        day = _iso_day(block["date"])
        if day > date or day in by_day:
            raise ValueError("分时重复或晚于目标日期")
        prev = float(block["prec"])
        if not math.isfinite(prev) or prev <= 0:
            raise ValueError("分时前收无效")
        points, _ = _minutes(block["data"], unit)
        if (day < date or closed) and len(points) != len(SLOTS):
            raise ValueError("分时交易日不完整")
        by_day[day] = dict(date=day, prev=prev, points=points)
    if not by_day or max(by_day) != date:
        raise ValueError("分时未更新到目标日期")
    return [by_day[key] for key in sorted(by_day)[-5:]]


def _candles(rows, unit, date, closed):
    by_day = {}
    # 盘中请求 240 根可能覆盖第六个交易日下午，仅保留最新五个交易日。
    recent = set(sorted({r[0][:8] for r in rows})[-5:])
    for row in rows:
        stamp = row[0]
        if len(stamp) != 12 or not stamp.isdigit():
            raise ValueError("分钟 K 线时间无效")
        day, end = _iso_day(stamp[:8]), stamp[8:]
        if day > date:
            raise ValueError("分钟 K 线晚于目标日期")
        if stamp[:8] not in recent or not ("0930" < end <= "1130" or "1300" < end <= "1500"):
            continue
        bars = by_day.setdefault(day, [])
        if len(bars) >= len(ENDS) or end != ENDS[len(bars)]:
            raise ValueError("分钟 K 线间隔异常")
        op, close, high, low, vol = map(float, row[1:6])
        if (not all(math.isfinite(x) for x in (op, close, high, low, vol)) or vol < 0
                or not 0 < low <= min(op, close) <= max(op, close) <= high):
            raise ValueError("分钟 K 线价量异常")
        bars.append([f"{day} {end[:2]}:{end[2:]}", op, high, low, close, round(vol / unit, 4)])
    if not by_day or max(by_day) != date:
        raise ValueError("分钟 K 线未更新到目标日期")
    result = []
    for day in sorted(by_day)[-5:]:
        if (day < date or closed) and len(by_day[day]) != len(ENDS):
            raise ValueError("分钟 K 线交易日不完整")
        result.extend(by_day[day])
    return result


def _read(kind, rows, unit, date, ref):
    closed = ref is not None and ref["quoteTime"][11:16] >= "15:00"
    parse = _days if kind == "days" else _candles
    result = parse(rows, unit, date, closed)
    if ref is None:
        return result
    bars = ref["daily"][-5:]
    dates = [d["date"] for d in result] if kind == "days" else sorted({b[0][:10] for b in result})
    if dates != [r[0] for r in bars[-len(dates):]]:
        raise ValueError("分钟数据与日线交易日不符")
    if closed:
        # 只比较最新交易日。历史日线为前复权，除息前的分钟价不应直接与之比较。
        daily = bars[-1]
        if kind == "days":
            points = result[-1]["points"]
            last, volume = points[-1][1], math.fsum(p[2] for p in points)
        else:
            recent = result[-len(ENDS):]
            last, volume = recent[-1][4], math.fsum(b[5] for b in recent)
            if (recent[0][1] != daily[1] or max(b[2] for b in recent) > daily[2]
                    or min(b[3] for b in recent) < daily[3]):
                raise ValueError("分钟 K 线与日线开盘价或高低区间不符")
        # 分段成交量有按手取整的差异，原始数据保留来源精度。
        tolerance = 1 if kind == "days" else len(ENDS) / 2 + 1
        if daily[4] != last or abs(daily[5] - volume) > tolerance:
            raise ValueError("分钟数据与日线收盘价或成交量不符")
    return result


def _one(code, date, refresh):
    path = CACHE / date / f"{code}.json"
    quote_path = QUOTES / f"{code}.json"
    unit = 100 if code.startswith("688") else 1
    try:
        ref = json.loads(quote_path.read_bytes()) if quote_path.exists() else None
        if ref and (ref["code"] != code or ref["asOf"] != date):
            return {}
    except _ERRORS:
        return {}
    raw = {"code": code, "date": date}
    if not refresh and path.exists():
        try:
            saved = json.loads(path.read_bytes())
            if saved["code"] == code and saved["date"] == date:
                raw = saved
        except _ERRORS:
            pass
    updated = False
    result = {}
    for kind in ("days", "m5"):
        if kind in raw:
            try:
                result[kind] = _read(kind, raw[kind], unit, date, ref)
                continue
            except _ERRORS:
                raw.pop(kind)
        for attempt in range(2):
            try:
                if attempt:
                    time.sleep(.6)
                rows = _request(code, date, kind)
                result[kind] = _read(kind, rows, unit, date, ref)
                raw[kind] = rows
                updated = True
                break
            except _ERRORS:
                pass
    if updated and (not path.exists() or len(result) == 2):
        tmp = path.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
        tmp.write_text(json.dumps(raw, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
                       encoding="utf-8")
        tmp.replace(path)
    return result


def fetch_periods(codes, date, refresh=False):
    """五日分时和 5 分钟 K 线各自独立校验，缺失不合成、不沿用其他日期。"""
    if _iso_day(date.replace("-", "")) != date:
        raise ValueError("无效交易日期")
    unique = list(dict.fromkeys(codes))
    for code in unique:
        _symbol(code)
    (CACHE / date).mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=5) as pool:
        jobs = {code: pool.submit(_one, code, date, refresh) for code in unique}
        return {code: data for code, job in jobs.items() if (data := job.result())}
