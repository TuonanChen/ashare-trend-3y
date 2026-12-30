// node --test app/test_live.cjs。仅用本地构造的响应，测试不依赖网络及交易时段。
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const script = readFileSync(join(__dirname, 'live.js'), 'utf8');
const load = fetch => new Function('fetch', 'Date', script + '\nreturn refreshQuotes;')(
  fetch, class extends Date { static now() { return Date.parse('2025-08-08T08:30:00Z'); } }
);
const day = '2025-08-08', old = '2025-08-07';
function response(url, edit) {
  const [symbol, period] = new URL(url).searchParams.get('param').split(',');
  const quote = [];
  quote[2] = symbol.slice(2);
  quote[3] = '12.30';
  quote[6] = '3000';
  quote[30] = '20250808150101';
  quote[32] = '-1.28';
  const bars = [
    ['2025-06-30', '-5', '-6', '-3', '-8', '8000'],
    ['2025-07-31', '0', '0', '0', '0', '0'],
    [day, '12', '12.30', '12.7', '11.5', '3000']
  ];
  edit?.({symbol, period, quote, bars});
  const key = symbol === 'sh000001' ? period : 'qfq' + period;
  const node = {[key]: bars, qt: {[symbol]: quote}};
  return {ok: true, json: async () => ({code: 0, data: {[symbol]: node}})};
}

test('已收盘且交易日期相同只核对指数', async () => {
  let count = 0;
  const refresh = load(url => { count++; return response(url); });
  assert.deepEqual(await refresh(['600519'], day, null, undefined, true),
    {date: day, time: '15:01', unchanged: true});
  assert.equal(count, 1);
});

test('沪深北市场、去重、OHLCV 顺序、成交量单位、保留负价格和跳过无交易记录', async () => {
  const urls = [];
  const refresh = load(url => { urls.push(url); return response(url); });
  const result = await refresh(['000001', '600519', '688001', '920001', '688001'], old);
  assert.equal(urls.length, 9);
  for (const symbol of ['sz000001', 'sh600519', 'sh688001', 'bj920001']) {
    assert.ok(urls.some(url => url.includes(symbol + ',day,,,600,qfq')));
    assert.ok(urls.some(url => url.includes(symbol + ',month,,,180,qfq')));
    const data = result.quotes[symbol.slice(2)];
    assert.equal(data.change, -1.28);
    for (const series of [data.daily, data.monthly]) {
      assert.equal(series.length, 2);
      assert.equal(series[0][4], -6);
      assert.deepEqual(series[1], [day, 12, 12.7, 11.5, 12.3, symbol === 'sh688001' ? 30 : 3000]);
    }
  }
});

test('指数回退时拒绝更新，主站异常时重试备用域名', async () => {
  const refresh = load(url => {
    if (url.includes('web.ifzq.')) throw Error('offline');
    return response(url);
  });
  assert.equal((await refresh(['000001'], old)).date, day);
  await assert.rejects(refresh(['000001'], '2025-08-11'), /交易日期/);
});

test('少量数据错误列入待核，大面积缺失拒绝返回结果', async () => {
  const refresh = load(url => response(url, ({symbol, period, bars, quote}) => {
    if (symbol === 'sz000001' && period === 'month') { bars.at(-1)[2] = quote[3] = '12.33'; }
    if (symbol === 'sz000002') quote[2] = '000099';
    if (symbol === 'sz000003') bars.at(-1)[4] = '13.5';
  }));
  const result = await refresh(['000001', '600519'], old);
  assert.deepEqual(result.missing, ['000001']);
  assert.deepEqual(Object.keys(result.quotes), ['600519']);
  await assert.rejects(refresh(['000001', '000002', '000003', '600519'], old), /保留原结果/);
});

test('盘中日线、月线按日线时点核对末根价格', async () => {
  const refresh = load(url => response(url, ({period, bars, quote}) => {
    quote[30] = '20250808141515';
    if (period === 'month') bars.at(-1)[2] = quote[3] = '12.31';
  }));
  const {quotes} = await refresh(['600519'], old);
  assert.equal(quotes['600519'].monthly.at(-1)[4], quotes['600519'].daily.at(-1)[4]);
});

test('最多同时四个请求，取消后中止全部下载，不再发新请求', async () => {
  const controller = new AbortController();
  let started = 0, aborted = 0;
  const refresh = load((url, {signal}) => {
    if (url.includes('sh000001')) return response(url);
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => { aborted++; reject(signal.reason); });
      if (++started === 4) setImmediate(() => controller.abort());
    });
  });
  await assert.rejects(refresh(['600519', '688001', '920001', '000001', '000002'], old,
    controller.signal), {name: 'AbortError'});
  assert.equal(started, 4);
  assert.equal(aborted, 4);
});
