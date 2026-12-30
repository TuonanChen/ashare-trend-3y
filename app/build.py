"""生成本机单页、选股名单和可独立部署的静态站。"""
import argparse
import base64
import csv
import gzip
import io
import json
from pathlib import Path
import tempfile
import webbrowser
import zipfile

from engine import DAY, MONTH, averages, candidates, screen
from quotes import fetch_many
from intraday import fetch_intraday
from periods import fetch_periods

APP = Path(__file__).resolve().parent
ROOT = APP.parent
CACHE = ROOT / "cache"
HTML = ROOT / "index.html"


def save(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        handle.write(body)
    Path(handle.name).replace(path)


def pack(data):
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return base64.b64encode(gzip.compress(raw.encode(), compresslevel=6, mtime=0)).decode()


def export(data, rising=False):
    out = io.StringIO(newline="")
    writer = csv.writer(out)
    years = data["years"][-4:]
    extra = (["上月交易日", "上一交易日"] +
             [f"上月MA{n}" for n in MONTH] + [f"上日MA{n}" for n in DAY]) if rising else []
    writer.writerow(["交易日", "代码", "名称", "行业", "价格(元)", "涨跌幅(%)"] +
                    [f"{y}归母净利润(元)" for y in years] +
                    [f"月MA{n}" for n in MONTH] + [f"日MA{n}" for n in DAY] + extra)
    for c in data["risingHits" if rising else "hits"]:
        q = data["quotes"][c]
        name, sector, profits = data["stocks"][c]
        ma, previous = [], []
        for key, periods in [("monthly", MONTH), ("daily", DAY)]:
            closes = [d[4] for d in q[key]]
            _, v = averages(closes, periods)
            ma.extend(f"{x:.6f}" for x in v)
            if rising:
                _, prev = averages(closes[:-1], periods)
                previous.extend(f"{x:.6f}" for x in prev)
        if rising:
            ma.extend([q["monthly"][-2][0], q["daily"][-2][0], *previous])
        writer.writerow([data["date"], f'="{c}"', name, sector, q["daily"][-1][4], q["change"]] +
                        [f"{v/100:.2f}" for v in profits[-4:]] + ma)
    return out.getvalue().encode("utf-8-sig")


def run(offline=False, open_page=False):
    if offline:
        finance = json.loads((CACHE/"profit.json").read_bytes())
    else:
        from profit import refresh
        finance = refresh()
    stocks, codes = candidates(finance)
    print(f"在市 {len(stocks):,} 只，连续三个年度归母净利润同比增长 {len(codes):,} 只")
    quotes = fetch_many(codes, refresh=not offline, log=print)
    data = screen(finance, stocks, codes, quotes)
    print(f"{data['date']} 多头排列 {len(data['hits'])} 只，逐条上升 {len(data['risingHits'])} 只，待核实 {len(data['missing'])} 只。")
    record = CACHE / "last.json"
    if record.exists():
        prev = json.loads(record.read_bytes())
        if (prev["date"], min(prev["time"], "15:00")) > (data["date"], min(data["time"], "15:00")):
            raise RuntimeError("新数据比原网页更旧，已保留原网页。")
    union = sorted(set(data["hits"]) | set(data["risingHits"]))
    data["ticks"] = fetch_intraday(union, data["date"], refresh=not offline)
    if not offline and len(data["ticks"]) < len(union):
        missing = [c for c in union if c not in data["ticks"]]
        cached = fetch_intraday(missing, data["date"], log=None)
        data["ticks"].update({c: t for c, t in cached.items() if t["time"] >= data["time"] or
                              (t["time"] >= "15:00" and data["time"] >= "15:00")})
    if union and not data["ticks"]:
        raise RuntimeError("未取得该交易日的分时图，已保留原有网页。")
    data["periods"] = fetch_periods(union, data["date"], refresh=not offline)
    complete = sum(len(p.get("days", [])) == 5 and bool(p.get("m5")) for p in data["periods"].values())
    print(f"五日分时和分钟 K 线 {complete}/{len(union)} 只")
    def read(name):
        return (APP/name).read_text("utf-8")
    page = read("layout.html").replace("@@STYLE@@", read("style.css")+"\n"+read("stock.css"))
    scripts = "\n;\n".join(read(n) for n in ["pako_inflate.min.js", "rule.js", "live.js", "ticks.js", "period-live.js", "series.js", "charts.js", "stock-plot.js", "stock.js", "app.js"])
    text = page.replace("@@JS@@", scripts).replace("@@DATA@@", pack(data)).encode("utf-8")
    report = export(data)
    rising_report = export(data, rising=True)
    bundle = io.BytesIO()
    with zipfile.ZipFile(bundle, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("index.html", text)
    save(ROOT/"选股名单.csv", report)
    save(ROOT/"逐条上升选股名单.csv", rising_report)
    save(ROOT/"静态网站.zip", bundle.getvalue())
    save(HTML, text)
    save(record, json.dumps({k:data[k] for k in ("date","time","hits","risingHits","missing")}).encode())
    print(HTML)
    if open_page:
        webbrowser.open(HTML.as_uri())


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cached", action="store_true", help="复用现有缓存重新生成网页")
    parser.add_argument("--open", action="store_true")
    args = parser.parse_args()
    run(args.cached, args.open)
