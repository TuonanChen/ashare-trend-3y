"""沪深北腾讯前复权行情，日、月 K 线均为 [日期, 开, 高, 低, 收, 量(手)]。"""

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
import gzip
import http.client
import json
import math
import os
from pathlib import Path
import re
import threading
import time


CACHE = Path(__file__).resolve().parents[1] / "cache" / "quotes"
SOURCE = "腾讯行情 · 前复权"
CHINA = timezone(timedelta(hours=8))
_worker = threading.local()
_ERRORS = (OSError, http.client.HTTPException, ValueError, TypeError, IndexError,
           KeyError, AttributeError, OverflowError, EOFError)


def _symbol(code):
    if not re.fullmatch(r"(?:00|30|60|68|92)[0-9]{4}", code):
        raise ValueError(f"非沪深北 A 股代码 {code!r}")
    return ("sh" if code[0] == "6" else "bj" if code[0] == "9" else "sz") + code


def _request(symbol, period, count):
    conn = getattr(_worker, "conn", None)
    if conn is None:
        conn = _worker.conn = http.client.HTTPSConnection("web.ifzq.gtimg.cn", timeout=10)
    path = f"/appstock/app/newfqkline/get?param={symbol},{period},,,{count},qfq"
    try:
        time.sleep(0.10)
        conn.request("GET", path, headers={"Accept-Encoding": "gzip", "User-Agent": "Mozilla/5.0"})
        response = conn.getresponse()
        raw = response.read()
        if response.status != 200:
            raise ValueError(f"腾讯行情 HTTP {response.status}")
        payload = json.loads(gzip.decompress(raw) if raw.startswith(b"\x1f\x8b") else raw)
        node = payload["data"][symbol]
        quote = node["qt"][symbol]
        if payload["code"] or quote[2] != symbol[2:]:
            raise ValueError("返回的交易所或代码不符")
        # 期间无除权事项时，前复权请求可能返回原始字段名。
        bars = node.get("qfq" + period) or node[period]
        divisor = 100 if symbol.startswith("sh688") else 1
        out = []
        for r in bars[-count:]:
            op, close, high, low, vol = map(float, r[1:6])
            if vol == 0:
                continue
            out.append([r[0], op, high, low, close, round(vol / divisor, 4)])
        return out, quote
    except Exception:
        conn.close()
        raise


def _month_bar(rows):
    return [rows[-1][0], rows[0][1], max(r[2] for r in rows), min(r[3] for r in rows),
            rows[-1][4], round(math.fsum(r[5] for r in rows), 4)]


def _validate(data, code):
    if data["code"] != code or data["source"] != SOURCE:
        raise ValueError("代码或复权口径不符")
    today = datetime.now(CHINA).date()
    for key, width in [("daily", 10), ("monthly", 7)]:
        prev = ""
        for iso, op, high, low, close, volume in data[key]:
            day = date.fromisoformat(iso)
            if (day > today or day.isoformat() != iso or day.weekday() > 4
                    or iso[:width] <= prev):
                raise ValueError(f"{key} 日期重复或无效 {iso}")
            prev = iso[:width]
            # 除息后历史前复权价格可能为负，不能抛弃这些历史收盘价。
            if (not all(math.isfinite(x) for x in (op, high, low, close, volume))
                    or volume <= 0 or not low <= min(op, close) <= max(op, close) <= high):
                raise ValueError(f"{key} 价格或成交量异常 {iso}")
    day, month = data["daily"][-1], data["monthly"][-1]
    if day[0] != month[0] or day[4] != month[4] or day[4] <= 0 or day[0] != data["asOf"]:
        raise ValueError("最新日线与月线不符")
    # 以月线成交量与高低开收复核日线，不将停牌、节假日期间的空白补成零值。
    # 首个重叠月份的日线可能从月中开始，仅核对该月最后一个收盘日与收盘价。
    grouped = {}
    for row in data["daily"]:
        grouped.setdefault(row[0][:7], []).append(row)
    start = data["daily"][0][0][:7]
    overlap = {r[0][:7]: r for r in data["monthly"] if r[0][:7] >= start}
    if grouped.keys() != overlap.keys():
        raise ValueError("日线或月线有缺口")
    for key, rows in grouped.items():
        actual = overlap[key]
        if key == start and len(data["daily"]) == 600:
            if rows[-1][0] != actual[0] or rows[-1][4] != actual[4]:
                raise ValueError(f"{key} 月末收盘价不符")
        elif _month_bar(rows) != actual:
            raise ValueError(f"{key} 日线与月线的价格或成交量不符")
    return data


def _download(code):
    sym = _symbol(code)
    daily, quote = _request(sym, "day", 600)
    monthly, _ = _request(sym, "month", 180)
    stamp = datetime.strptime(quote[30], "%Y%m%d%H%M%S")
    if float(quote[6]) > 0 and (stamp.date().isoformat() != daily[-1][0]
                               or float(quote[3]) != daily[-1][4]):
        raise ValueError("最新报价与日线不符")
    if stamp.hour < 15 and daily[-1][0] == monthly[-1][0]:
        # 盘中两次请求之间可能已有新成交，以日线对应的时刻重算当月。
        month = daily[-1][0][:7]
        monthly[-1] = _month_bar([r for r in daily if r[0].startswith(month)])
    return _validate({
        "code": code, "source": SOURCE, "name": quote[1],
        "asOf": daily[-1][0], "quoteTime": stamp.isoformat(timespec="seconds"),
        "changePct": float(quote[32]) if float(quote[6]) > 0 else None,
        "daily": daily, "monthly": monthly,
    }, code)


def _fetch(code, refresh):
    target = CACHE / f"{code}.json"
    previous = None
    if target.exists():
        try:
            previous = _validate(json.loads(target.read_bytes()), code)
            if not refresh:
                return previous
        except _ERRORS:
            pass
    for attempt in range(3):
        try:
            if attempt:
                time.sleep(0.8 * 2 ** (attempt - 1))
            result = _download(code)
            if previous and (result["asOf"] < previous["asOf"]
                             or len(result["daily"]) < min(250, len(previous["daily"]))
                             or len(result["monthly"]) < min(90, len(previous["monthly"]))):
                raise ValueError("本次数据早于缓存或历史截断")
            tmp = target.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
            tmp.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":"),
                                      allow_nan=False), encoding="utf-8")
            tmp.replace(target)
            return result
        except _ERRORS as exc:
            error = f"{type(exc).__name__} {exc}"[:128]
    if previous:
        return {**previous, "stale": True, "error": error}
    return {"code": code, "daily": [], "monthly": [], "asOf": "", "source": SOURCE,
            "error": error}


def fetch_many(codes: list[str], refresh=False, *, workers=6, log=None):
    """默认优先使用缓存，refresh=True 强制联网。单股错误见 error，旧缓存回退带 stale。"""
    unique = list(dict.fromkeys(codes))
    for code in unique:
        _symbol(code)
    CACHE.mkdir(parents=True, exist_ok=True)
    result = {}
    with ThreadPoolExecutor(max_workers=workers) as pool:
        jobs = {pool.submit(_fetch, c, refresh): c for c in unique}
        for i, job in enumerate(as_completed(jobs), start=1):
            code = jobs[job]
            result[code] = job.result()
            if log and (i % 50 == 0 or i == len(jobs)):
                errors = sum("error" in row for row in result.values())
                log(f"腾讯前复权日线、月线 {i}/{len(jobs)}，待核对 {errors} 只")
    return {code: result[code] for code in unique}
