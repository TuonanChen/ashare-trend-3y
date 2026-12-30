// 更新期间只写本次结果。由调用方在成功返回后一次性切换页面数据。
async function refreshQuotes(codes, baseDay, signal, progress = () => {}, baseClosed = false) {
  const hosts = [
    'https://web.ifzq.gtimg.cn/appstock/app/',
    'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/'
  ];
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const symbolOf = code => (code[0] === '6' ? 'sh' : code[0] === '9' ? 'bj' : 'sz') + code;
  const validDay = day => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    const d = new Date(day);
    return Number.isFinite(+d) && d.toISOString().startsWith(day) &&
      d.getUTCDay() !== 0 && d.getUTCDay() !== 6;
  };
  if (!validDay(baseDay) || !Array.isArray(codes) || !codes.length ||
      codes.some(c => typeof c !== 'string' || !/^(?:00|30|60|68|92)\d{4}$/.test(c))) {
    throw Error('股票名单或快照日期有误，请重新载入页面。');
  }
  const list = [...new Set(codes)];
  const requests = new Set();
  let stopped = false;
  function cancel() {
    stopped = true;
    for (const controller of requests) controller.abort();
  }
  function check() {
    if (stopped || signal?.aborted) throw new DOMException('已取消本次更新。', 'AbortError');
  }
  async function get(url) {
    check();
    const controller = new AbortController();
    requests.add(controller);
    const timeout = setTimeout(() => controller.abort(), 9000);
    try {
      const response = await fetch(url, {
        signal: controller.signal, credentials: 'omit', cache: 'no-store',
        redirect: 'error', referrerPolicy: 'no-referrer'
      });
      if (!response.ok) throw Error();
      const result = await response.json();
      check();
      return result;
    } finally {
      clearTimeout(timeout);
      requests.delete(controller);
    }
  }
  function number(value) {
    if ((typeof value !== 'string' && typeof value !== 'number') ||
        !String(value).trim() || !Number.isFinite(+value)) throw Error();
    return +value;
  }
  // 始终请求 qfq。区间内无除权事项时，腾讯可能直接返回 day / month。
  async function series(host, symbol, period, count) {
    const json = await get(host + 'newfqkline/get?param=' + symbol + ',' + period + ',,,' + count + ',qfq');
    const node = json?.data?.[symbol], qt = node?.qt?.[symbol];
    if (json?.code !== 0 || !Array.isArray(qt) || qt[2] !== symbol.slice(2)) throw Error();
    const stamp = String(qt[30]);
    if (!/^\d{8}(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(stamp)) throw Error();
    const date = stamp.slice(0, 4) + '-' + stamp.slice(4, 6) + '-' + stamp.slice(6, 8);
    const time = stamp.slice(8, 10) + ':' + stamp.slice(10, 12);
    if (date < baseDay || date > today || number(qt[6]) <= 0) throw Error();
    const raw = node['qfq' + period]?.length ? node['qfq' + period] : node[period];
    if (!Array.isArray(raw)) throw Error();
    const divisor = symbol.startsWith('sh688') ? 100 : 1;
    const bars = [];
    let previous = '';
    for (const row of raw.slice(-count)) {
      if (!Array.isArray(row) || row.length < 6) throw Error();
      const volume = number(row[5]);
      if (!volume) continue;
      const day = row[0], key = day.slice(0, period === 'month' ? 7 : 10);
      if (!validDay(day) || day > date || key <= previous || volume < 0) throw Error();
      previous = key;
      // 前复权历史价格可能为负，不能只保留正数收盘价。
      const [open, close, high, low] = row.slice(1, 5).map(number);
      if (low > Math.min(open, close) || high < Math.max(open, close)) throw Error();
      bars.push([day, open, high, low, close, Math.round(volume / divisor * 10000) / 10000]);
    }
    const last = bars[bars.length - 1];
    if (!last || last[0] !== date || last[4] <= 0 || last[4] !== number(qt[3])) throw Error();
    return {bars, date, time, qt};
  }
  async function retry(action, message) {
    for (const host of hosts) {
      check();
      try { return await action(host); } catch { check(); }
    }
    throw Error(message);
  }
  async function run() {
    check();
    progress('正在核对上证指数交易日期…');
    const {date, time} = await retry(host => series(host, 'sh000001', 'day', 3), '暂时无法核实最新交易日期，已保留原结果。');
    check();
    if (baseClosed && date === baseDay) return {date, time, unchanged: true};

    const quotes = {}, missing = [];
    async function readStock(code, host) {
      const symbol = symbolOf(code);
      const day = await series(host, symbol, 'day', 600);
      if (day.date !== date) throw Error();
      const month = await series(host, symbol, 'month', 180);
      if (month.date !== date) throw Error();
      const d = day.bars[day.bars.length - 1], m = month.bars[month.bars.length - 1];
      if (m[4] !== d[4]) {
        // 盘中两次请求相隔数秒，按日线的时点统一本月收盘价。收盘后必须完全一致。
        if (time >= '15:00' || date < today || day.time >= '15:00' || month.time >= '15:00') throw Error();
        m[4] = d[4];
        m[2] = Math.max(m[2], d[2]);
        m[3] = Math.min(m[3], d[3]);
      }
      const pct = day.qt[32];
      return {daily: day.bars, monthly: month.bars, change: pct == null || pct === '' ? null : number(pct)};
    }
    let at = 0, done = 0;
    const report = () => progress('核对日线和月线 ' + done + ' / ' + list.length +
      (missing.length ? '，待核 ' + missing.length + ' 只' : ''));
    async function worker() {
      while (at < list.length) {
        check();
        const code = list[at++];
        try {
          quotes[code] = await retry(host => readStock(code, host), '行情不完整');
        } catch {
          check();
          missing.push(code);
          if (missing.length > Math.max(2, Math.floor(list.length * 0.01)) || missing.length === list.length) {
            throw Error('部分股票行情无法核实，已保留原结果，请稍后重试。');
          }
        }
        check();
        done++;
        if (done <= 3 || done % 5 === 0 || done === list.length) report();
      }
    }
    report();
    await Promise.all(Array.from({length: Math.min(4, list.length)}, worker));
    check();
    return {date, time, quotes, missing: missing.sort()};
  }
  signal?.addEventListener('abort', cancel, {once: true});
  try { return await run(); } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
  }
}
