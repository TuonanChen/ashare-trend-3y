"""获取在市 A 股名单、年报归属于母公司股东的净利润及行业。无第三方依赖。

refresh() 联网重取 2022—2025 年报及在市名单。
python app/profit.py --history 也重取 2014—2021 的展示数据。
"""

import argparse
import json
import re
import subprocess
import tempfile
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlencode

FILE = Path(__file__).resolve().parents[1] / "cache" / "profit.json"
FIRST_YEAR = 2014
SCREEN_YEARS = (2022, 2023, 2024, 2025)
SINA = "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center."
SIZE = 500
CHINA = timezone(timedelta(hours=8))


def _read(url, referer, parse):
    """分别重试网络错误、格式异常和分页校验失败。"""
    for attempt in range(4):
        target = url.replace("://datacenter.", "://datacenter-web.") if attempt in (1, 3) else url
        try:
            data = subprocess.run(
                ["curl", "-q", "--compressed", "-fsS", "--connect-timeout", "6",
                 "--max-time", str(10 + attempt * 3), "-e", referer,
                 "-A", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", target],
                capture_output=True, timeout=24, check=True,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            ).stdout
            try:
                body = data.decode("utf-8-sig")
            except UnicodeDecodeError:
                body = data.decode("gb18030")
            return parse(json.loads(body, parse_float=Decimal))
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
            if attempt == 3:
                raise RuntimeError(f"数据下载或校验失败，请稍后重试。{exc}") from exc
            time.sleep(0.5 + attempt)


def _clean(name):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", name))


def _universe(pool):
    """新浪按证券代码分页，巨潮简称仅用于修正除权息等临时前缀。"""
    ref = "https://vip.stock.finance.sina.com.cn/"
    n = _read(SINA + "getHQNodeStockCount?node=hs_a", ref, int)
    if not 4000 <= n <= 50000:
        raise RuntimeError("在市 A 股总数异常。")

    def page(i):
        def parse(rows):
            if not isinstance(rows, list) or len(rows) != min(100, n - 100 * (i - 1)):
                raise ValueError(f"股票名单第 {i} 页不完整。")
            return [(r["symbol"], r["code"], _clean(r["name"])) for r in rows]

        return _read(SINA + f"getHQNodeData?page={i}&num=100&sort=symbol&asc=1&node=hs_a"
                     "&symbol=&_s_r_a=page", ref, parse)

    aliases = pool.submit(
        _read, "https://www.cninfo.com.cn/new/data/szse_stock.json", "https://www.cninfo.com.cn/",
        lambda obj: {r["code"]: _clean(r["zwjc"]) for r in obj["stockList"] if r["category"] == "A股"},
    )
    rows = [r for part in pool.map(page, range(1, (n + 99) // 100 + 1)) for r in part]
    try:
        full = aliases.result()
    except RuntimeError:
        full = {}
    names = {}
    previous = ""
    for symbol, code, name in rows:
        if (not re.fullmatch(r"(sh|sz|bj)[0-9]{6}", symbol) or symbol[2:] != code
                or not name or previous >= symbol or code in names):
            raise RuntimeError(f"在市名单出现重复、乱序或异常证券 {code}。")
        previous = symbol
        short = re.sub(r"^(XD|XR|DR|[NC](?=[\u4e00-\u9fff]))", "", name)
        alias = full.get(code, "")
        names[code] = alias if name == alias or (short and alias.startswith(short)) else short or name
    if len(names) != n or {s[:2] for s, _, _ in rows} != {"sh", "sz", "bj"}:
        raise RuntimeError("沪深北三市名单不完整。")
    return dict(sorted(names.items()))


def _annual(year, pool):
    """按唯一证券代码升序抓取年报，校验公告日与机构代码，保留分的精度。"""
    period = f"{year}-12-31"
    today = datetime.now(CHINA).date()

    def page(i):
        params = urlencode(dict(
            reportName="RPT_LICO_FN_CPD",
            columns="SECURITY_CODE,SECUCODE,ORG_CODE,PARENT_NETPROFIT,REPORTDATE,PUBLISHNAME,NOTICE_DATE",
            filter=f"""(REPORTDATE='{period}')(SECURITY_TYPE_CODE="058001001")""",
            pageSize=SIZE, pageNumber=i, sortColumns="SECURITY_CODE", sortTypes=1,
            source="WEB", client="WEB",
        ))

        def parse(obj):
            result = obj["result"]
            n, rows = result["count"], result["data"]
            if (obj["success"] is not True or not 1000 <= n <= 50000
                    or result["pages"] != (n + SIZE - 1) // SIZE
                    or len(rows) != min(SIZE, n - SIZE * (i - 1))):
                raise ValueError(f"{year} 年报第 {i} 页不完整。")
            return n, rows

        return _read("https://datacenter.eastmoney.com/api/data/v1/get?" + params,
                     "https://data.eastmoney.com/", parse)

    n, rows = page(1)
    for count, part in pool.map(page, range(2, (n + SIZE - 1) // SIZE + 1)):
        if n != count:
            raise RuntimeError(f"{year} 年报分页期间总数变动。")
        rows.extend(part)
    out = {}
    previous = ""
    for row in rows:
        symbol, code = row["SECUCODE"], row["SECURITY_CODE"]
        if (code <= previous or not re.fullmatch(r"[0-9]{6}\.(SH|SZ|BJ)", symbol)
                or symbol[:6] != code or row["REPORTDATE"][:10] != period):
            raise RuntimeError(f"{year} 年报重复、乱序或报告期错误，涉及 {code}。")
        previous = code
        notice = (row["NOTICE_DATE"] or "")[:10]
        profit, org = row["PARENT_NETPROFIT"], row["ORG_CODE"]
        if profit is None or not org or not notice or not date(year, 12, 31) < date.fromisoformat(notice) <= today:
            continue
        if type(profit) not in (int, Decimal) or profit * 100 != int(profit * 100):
            raise RuntimeError(f"{year} 年报 {code} 的归母净利润不是有效人民币金额。")
        out[code] = [int(profit * 100), row["PUBLISHNAME"] or "", str(org), notice]
    if len(out) < n * 0.9:
        raise RuntimeError(f"{year} 年报有效数据不足。")
    return out


def _assemble(names, annual, old):
    """按机构代码防止同一证券代码的不同主体拼接，缺年不填零。"""
    stocks = {}
    years = sorted(annual)
    for code, name in names.items():
        rows = {y: annual[y][code] for y in years if code in annual[y]}
        latest = rows[max(rows)] if rows else None
        org = latest[2] if latest else ""
        prior = old.get("stocks", {}).get(code, {})
        profits = {}
        if org and prior.get("org") == org:
            profits = {str(y): prior["profits"][str(y)] for y in range(FIRST_YEAR, years[0])
                       if str(y) in prior["profits"]}
        for year, row in rows.items():
            if row[2] == org:
                profits[str(year)] = row[0] / 100
        stocks[code] = {"name": name, "industry": latest[1] if latest else "",
                        "org": org, "profits": profits}
    prior = old.get("stocks", {})
    complete = sum(all(str(y) in s["profits"] for y in SCREEN_YEARS) for s in stocks.values())
    if complete < len(names) * 0.8 or len(names) < len(prior) * 0.95:
        raise RuntimeError("在市名单或年报有效覆盖率异常，保留原缓存。")
    for year in range(FIRST_YEAR, SCREEN_YEARS[-1] + 1):
        key = str(year)
        coverage = sum(key in s["profits"] for s in stocks.values())
        before = sum(key in s["profits"] for s in prior.values())
        if not coverage or coverage < before * 0.95:
            raise RuntimeError(f"{year} 年报覆盖率下降，保留原缓存。")
    return {
        "source": "东方财富业绩报表（RPT_LICO_FN_CPD.PARENT_NETPROFIT）",
        "asOf": datetime.now(CHINA).date().isoformat(),
        "years": sorted({int(y) for s in stocks.values() for y in s["profits"]}),
        "unit": "元", "stocks": stocks,
    }


def _save(data):
    FILE.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=FILE.parent, delete=False, suffix=".tmp") as f:
        tmp = Path(f.name)
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
                       encoding="utf-8")
        tmp.replace(FILE)
    finally:
        tmp.unlink(missing_ok=True)


def refresh(history=False, log=print):
    """完整下载并校验后原子替换缓存。首次运行自动补齐展示历史。"""
    old = json.loads(FILE.read_bytes()) if FILE.exists() else {}
    if history or old.get("years") != list(range(FIRST_YEAR, SCREEN_YEARS[-1] + 1)):
        start = FIRST_YEAR
    else:
        start = SCREEN_YEARS[0]
    with ThreadPoolExecutor(max_workers=5) as pool:
        names = _universe(pool)
        log(f"已核验在市 A 股 {len(names):,} 只。")
        annual = {}
        for y in range(SCREEN_YEARS[-1], start - 1, -1):
            annual[y] = _annual(y, pool)
            log(f"{y} 年年报已核验 {len(annual[y]):,} 条。")
    data = _assemble(names, annual, old)
    _save(data)
    return data


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--history", action="store_true", help="同步更新 2014—2021 年历史展示数据")
    refresh(history=parser.parse_args().history)
