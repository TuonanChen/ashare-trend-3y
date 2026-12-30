// 腾讯分时接口每次只返回一只股票。仅返回同一交易日、时间连续的可用分时。
async function fetchTicks(codes, date, signal, progress = () => {}) {
  const day = new Date(date);
  if (!Array.isArray(codes) || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(+day) || !day.toISOString().startsWith(date) ||
      [0, 6].includes(day.getUTCDay())) throw Error('股票名单或分时日期无效。');
  const target = date.replace(/-/g, '');
  const list = [...new Set(codes.filter(c => typeof c === 'string' && /^(00|30|60|68|92)\d{4}$/.test(c)))];
  const hosts = [
    'https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=',
    'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/minute/query?code='
  ];
  const result = {}, pending = new Set();
  const num = v => (typeof v === 'string' || typeof v === 'number') && String(v).trim() &&
    Number.isFinite(+v) ? +v : null;
  const positive = v => num(v) > 0 ? +v : null;
  const hhmm = t => t.slice(0, 2) + ':' + t.slice(2, 4);
  function market(qt, divisor) {
    // 科创板五档委托量已经以手计，只有成交量及内外盘才需要从股换算成手。
    const book = start => Array.from({length: 5}, (_, i) => {
      const price = positive(qt[start + i * 2]), size = positive(qt[start + i * 2 + 1]);
      return price && size ? [price, size] : [null, null];
    });
    const traded = v => num(v) !== null && +v >= 0 ? +v / divisor : null;
    const yuan = v => positive(v) ? Math.round(+v * 1e8) : null;
    // 39 为市盈率 TTM，44、45 为以亿元计的流通市值、总市值。
    return {bids: book(9), asks: book(19), high: positive(qt[33]), low: positive(qt[34]),
      limitUp: positive(qt[47]), limitDown: positive(qt[48]),
      pe: num(qt[39]) || null, pb: num(qt[46]) || null, cap: yuan(qt[45]), floatCap: yuan(qt[44]),
      outer: traded(qt[7]), inner: traded(qt[8]), ratio: positive(qt[49])};
  }
  function parse(json, symbol) {
    const node = json?.data?.[symbol], qt = node?.qt?.[symbol], raw = node?.data;
    const stamp = String(qt?.[30]);
    if (json?.code !== 0 || !Array.isArray(qt) || qt[2] !== symbol.slice(2) ||
        !Array.isArray(raw?.data) || String(raw.date) !== target || stamp.slice(0, 8) !== target ||
        !/^\d{8}(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(stamp) || ['D', 'S'].includes(qt[40])) return;
    const time = hhmm(stamp.slice(8));
    const divisor = symbol.startsWith('sh688') ? 100 : 1;
    const prev = positive(qt[4]), last = positive(qt[3]), total = positive(qt[6]), delta = num(qt[31]);
    if (!prev || !last || !total || (delta !== null && Math.abs(last - prev - delta) > 0.005)) return;
    const points = [];
    let cumulative = 0;
    for (const row of raw.data) {
      const [t, price, volume, value] = row.trim().split(/\s+/);
      if (!/^[0-2]\d[0-5]\d$/.test(t)) return;
      // 13:00 是上午收盘的重复点。15:00 后的盘后成交不参与分时图。
      if (!((t >= '0930' && t <= '1130') || (t > '1300' && t <= '1500'))) continue;
      const index = +t.slice(0, 2) * 60 + +t.slice(2) - 570 - (t > '1300' ? 90 : 0);
      const p = positive(price), v = num(volume), amount = positive(value);
      if (index !== points.length || !p || !Number.isSafeInteger(v) || v < cumulative) return;
      // 北交所部分分时只给价格和累计量，缺少金额时不估算均价。
      const avg = amount && v > 0 ? amount * divisor / (100 * v) : null;
      points.push([hhmm(t), p, (v - cumulative) / divisor, avg === null ? null : +avg.toFixed(4)]);
      cumulative = v;
    }
    if (!points.length || points.at(-1)[1] !== last || cumulative !== total ||
        (time >= '15:00' && points.length !== 241)) return;
    const parts = String(qt[35]).split('/');
    let amount = parts.length === 3 ? positive(parts[2]) : null;
    if (!amount && positive(qt[57])) amount = +(qt[57] * 10000).toFixed(2);
    const volume = total / divisor;
    const turnover = num(qt[38]);
    if (turnover < 0 || (amount && (amount / (volume * 100) < last / 3 ||
        amount / (volume * 100) > last * 3))) return;
    // qt[59] 是盘后成交量，不能用作现手。此接口也未提供可核实的涨速。
    return {date, time, prev, volume, amount, lot: null, bid: positive(qt[9]),
      ask: positive(qt[19]), turnover, delta, speed: null, points, ...market(qt, divisor)};
  }
  let stopped = false, at = 0, done = 0;
  function stop() {
    stopped = true;
    for (const ctrl of pending) ctrl.abort();
  }
  function check() {
    if (stopped || signal?.aborted) throw new DOMException('已取消分时更新。', 'AbortError');
  }
  async function worker() {
    while (at < list.length) {
      check();
      const code = list[at++];
      const symbol = (code[0] === '6' ? 'sh' : code[0] === '9' ? 'bj' : 'sz') + code;
      for (const host of hosts) {
        check();
        const ctrl = new AbortController();
        pending.add(ctrl);
        const timer = setTimeout(() => ctrl.abort(), 6500);
        try {
          const res = await fetch(host + symbol, {signal: ctrl.signal, credentials: 'omit',
            cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error'});
          const tick = res.ok && parse(await res.json(), symbol);
          if (tick) { result[code] = tick; break; }
        } catch { check(); } finally {
          clearTimeout(timer);
          pending.delete(ctrl);
        }
      }
      check();
      progress('更新分时 ' + (++done) + ' / ' + list.length);
    }
  }
  signal?.addEventListener('abort', stop, {once: true});
  try {
    check();
    await Promise.all(Array.from({length: Math.min(4, list.length)}, worker));
    check();
    return result;
  } finally {
    signal?.removeEventListener('abort', stop);
    stop();
  }
}
