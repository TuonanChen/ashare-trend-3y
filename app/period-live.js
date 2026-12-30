// 每只股票并行取两份原始行情。五日分时和 5 分钟 K 线互不推算，某一项失败返回空数组。
async function fetchPeriods(code, date, signal) {
  const iso = ymd => ymd.slice(0, 4) + '-' + ymd.slice(4, 6) + '-' + ymd.slice(6);
  const hm = t => t.slice(0, 2) + ':' + t.slice(2);
  function valid(ymd) {
    if (!/^\d{8}$/.test(ymd)) return false;
    const d = new Date(iso(ymd));
    return Number.isFinite(+d) && d.toISOString().startsWith(iso(ymd)) &&
      ![0, 6].includes(d.getUTCDay());
  }
  const end = String(date).replace(/-/g, '');
  if (typeof code !== 'string' || !/^(?:00|30|60|68|92)\d{4}$/.test(code) ||
      !valid(end) || date !== iso(end)) throw Error('股票代码或交易日期无效。');
  const symbol = (code[0] === '6' ? 'sh' : code[0] === '9' ? 'bj' : 'sz') + code;
  const divisor = code.startsWith('688') ? 100 : 1;
  const hosts = ['https://ifzq.gtimg.cn/appstock/app/', 'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/'];
  const num = v => (typeof v === 'string' || typeof v === 'number') && String(v).trim() ? +v : NaN;
  const positive = n => Number.isFinite(n) && n > 0;
  // 09:30 为第 0 点，11:30 为 120，13:01 为 121，15:00 为 240。
  function slot(t) {
    if (!/^\d\d[0-5]\d$/.test(t) || !((t >= '0930' && t <= '1130') || (t > '1300' && t <= '1500'))) return -1;
    return +t.slice(0, 2) * 60 + +t.slice(2) - 570 - (t > '1300' ? 90 : 0);
  }
  function session(block, closed) {
    const prev = num(block.prec), points = [];
    if (!positive(prev) || !Array.isArray(block.data)) return;
    let last = 0;
    for (const raw of block.data) {
      if (typeof raw !== 'string') return;
      const [t, price, volume, amount] = raw.trim().split(/\s+/);
      const i = slot(t);
      if (i < 0) continue;
      const p = num(price), v = num(volume), a = num(amount);
      // 累计量不能跨缺口分配给某一分钟。北交所无累计额时不绘制均价。
      if (i !== points.length || !positive(p) || !Number.isSafeInteger(v) || v < last) return;
      const avg = v && positive(a) ? +(a * divisor / (100 * v)).toFixed(4) : null;
      points.push([hm(t), p, (v - last) / divisor, avg]);
      last = v;
    }
    if (points.length && (!closed || points.length === 241))
      return {date: iso(String(block.date)), prev, points};
  }
  function sessions(node, stamp) {
    const byDate = new Map(), seen = new Set();
    for (const block of node.data) {
      const d = String(block?.date);
      if (!valid(d) || d > end) continue;
      if (seen.has(d)) { byDate.delete(d); continue; }
      seen.add(d);
      const item = session(block, stamp >= d + '150000');
      if (item) byDate.set(d, item);
    }
    if (!byDate.has(end)) return [];
    return [...byDate.keys()].sort().slice(-5).map(d => byDate.get(d));
  }
  function candles(rows, unit, stamp) {
    const byDate = new Map();
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const key = String(row[0]).replace(/[- :]/g, ''), d = key.slice(0, 8), t = key.slice(8);
      if (d > end || !valid(d) || slot(t) <= 0 || slot(t) % 5) continue;
      if (!byDate.has(d)) byDate.set(d, []);
      const list = byDate.get(d);
      if (!list) continue;
      const [o, c, h, l, v] = row.slice(1, 6).map(num);
      // K 线时间为收线时刻，必须按 09:35、09:40 … 11:30、13:05 … 连续出现。
      if (slot(t) !== (list.length + 1) * 5 || ![o, c, h, l].every(positive) ||
          h < Math.max(o, c) || l > Math.min(o, c) || !Number.isFinite(v) || v < 0) {
        byDate.set(d, null);
        continue;
      }
      list.push([iso(d) + ' ' + hm(t), o, h, l, c, +(v / unit).toFixed(4)]);
    }
    const dates = [...byDate.keys()].sort().slice(-5).filter(d => {
      const list = byDate.get(d);
      return list?.length && (stamp < d + '150000' || list.length === 48);
    });
    return dates.at(-1) === end ? dates.flatMap(d => byDate.get(d)) : [];
  }
  function check() {
    if (signal?.aborted) throw new DOMException('已取消图表加载。', 'AbortError');
  }
  async function request(url) {
    check();
    const ctrl = new AbortController(), abort = () => ctrl.abort();
    const timeout = setTimeout(abort, 5500);
    signal?.addEventListener('abort', abort, {once: true});
    try {
      const res = await fetch(url, {signal: ctrl.signal, cache: 'no-store', credentials: 'omit',
        referrerPolicy: 'no-referrer', redirect: 'error'});
      if (!res.ok) throw Error();
      return await res.json();
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  }
  async function tencent(path, parse) {
    for (const host of hosts) {
      try {
        const obj = await request(host + path);
        const node = obj?.data?.[symbol], qt = node?.qt?.[symbol], stamp = String(qt?.[30]);
        if (obj?.code !== 0 || qt?.[2] !== code || !/^\d{8}(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(stamp) ||
            stamp.slice(0, 8) < end || !valid(stamp.slice(0, 8))) continue;
        const result = parse(node, stamp);
        if (stamp.startsWith(end) && stamp.slice(8) >= '150000') {
          const item = result.at(-1), close = item?.points ? item.points.at(-1)[1] : item?.[4];
          if (!positive(num(qt[3])) || close !== num(qt[3])) continue;
        }
        if (result.length) return result;
      } catch { check(); }
    }
    return [];
  }
  // 腾讯北交所分钟 K 线为空时，单独读取东方财富的原始不复权 K 线，其量已为手。
  async function beijing() {
    const url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=0.' + code +
      '&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57&klt=5&fqt=0&end=' + end + '&lmt=240';
    try {
      const obj = await request(url);
      if (obj.rc !== 0 || obj.data?.code !== code || obj.data.market !== 0) return [];
      const now = new Date(Date.now() + 8 * 3600000).toISOString().replace(/[-T:]/g, '').slice(0, 14);
      return candles(obj.data.klines.map(row => row.split(',')), 1, now);
    } catch { check(); return []; }
  }
  const [m5, days] = await Promise.all([
    symbol.startsWith('bj') ? beijing() :
      tencent('kline/mkline?param=' + symbol + ',m5,,240', (node, stamp) => candles(node.m5, divisor, stamp)),
    tencent('day/query?code=' + symbol, sessions)
  ]);
  check();
  return {m5, days};
}
