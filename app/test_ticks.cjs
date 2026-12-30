// node --test app/test_ticks.cjs，本地构造腾讯分时响应，不联网。
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const source = readFileSync(join(__dirname, 'ticks.js'), 'utf8');
const load = fetch => new Function('fetch', source + '\nreturn fetchTicks;')(fetch);
const date = '2026-12-30';

function response(url, edit) {
  const symbol = new URL(url).searchParams.get('code');
  const qt = [], data = {date: '20261230', data: []};
  // 首分钟 2 手，随后每分钟 1 手，13:00 的累计量与 11:30 一致。
  const scale = symbol.startsWith('sh688') ? 100 : 1;
  for (let i = 0; i <= 240; i++) {
    const clock = 570 + i + (i > 120 ? 90 : 0);
    const time = String(Math.floor(clock / 60) * 100 + clock % 60).padStart(4, '0');
    const row = time + ' 10.00 ' + (2 + i) * scale +
      (symbol.startsWith('bj') ? '' : ' ' + (2 + i) * 1000);
    data.data.push(row);
    if (i === 120) data.data.push(row.replace('1130', '1300'));
  }
  data.data.push('1506 10.00 ' + 243 * scale + ' 243000');
  qt[2] = symbol.slice(2);
  qt[3] = '10'; qt[4] = '9.5'; qt[6] = String(242 * scale);
  qt[9] = '9.99'; qt[19] = '10.05'; qt[30] = '20261230161537';
  qt[31] = '0.5'; qt[35] = '10/' + qt[6] + '/242000'; qt[38] = '5.22'; qt[59] = '1';
  edit?.({symbol, data, qt});
  const node = {data, qt: {[symbol]: qt}};
  return {ok: true, json: async () => ({code: 0, data: {[symbol]: node}})};
}

test('沪深北市场日期、量额单位、竞价时段、买卖价及累计均价', async () => {
  const urls = [], updates = [];
  const run = load(url => { urls.push(url); return response(url); });
  const ticks = await run(['600519', '688001', '920001', '000001', '000001'], date, null, t => updates.push(t));
  assert.equal(urls.length, 4);
  assert.equal(updates.length, 4);
  for (const symbol of ['sh600519', 'sh688001', 'bj920001', 'sz000001']) {
    assert.ok(urls.some(url => url.endsWith('=' + symbol)));
    const {points, ...header} = ticks[symbol.slice(2)];
    assert.deepEqual(header, {date, time: '16:15', prev: 9.5, volume: 242, amount: 242000,
      lot: null, bid: 9.99, ask: 10.05, turnover: 5.22, delta: 0.5, speed: null,
      bids: Array(5).fill([null, null]), asks: Array(5).fill([null, null]), high:null, low:null,
      limitUp: null, limitDown: null, pe: null, pb: null, cap: null, floatCap: null,
      outer: null, inner: null, ratio: null});
    assert.equal(points.length, 241);
    const avg = symbol.startsWith('bj') ? null : 10;
    assert.deepEqual(points[0], ['09:30', 10, 2, avg]);
    assert.deepEqual(points[120], ['11:30', 10, 1, avg]);
    assert.deepEqual(points[121], ['13:01', 10, 1, avg]);
    assert.deepEqual(points[240], ['15:00', 10, 1, avg]);
  }
});

test('五档均按手返回，科创板内外盘从股换为手，市值从亿元换成元', async () => {
  const run = load(url => response(url, ({symbol, qt}) => {
    qt[7] = symbol.startsWith('sh688') ? '13574' : '136';
    qt[8] = symbol.startsWith('sh688') ? '10626' : '106';
    qt.splice(9, 10, ...'9.99 4 9.98 8 9.97 10 9.96 32 9.95 2'.split(' '));
    qt.splice(19, 10, ...'10.05 2 10.06 20 10.07 46 10.08 5 10.09 2'.split(' '));
    qt[39] = '15.01'; qt[52] = '12.91'; qt[53] = '16.21';
    qt.splice(44, 6, ...'6416.06 7123.73 3.45 10.45 8.55 1.06'.split(' '));
  }));
  const codes = ['600036', '000333', '688018', '920001'];
  const rows = await run(codes, date);
  for (const code of codes) {
    const item = rows[code];
    assert.deepEqual(item.bids, [[9.99, 4], [9.98, 8], [9.97, 10], [9.96, 32], [9.95, 2]]);
    assert.deepEqual(item.asks, [[10.05, 2], [10.06, 20], [10.07, 46], [10.08, 5], [10.09, 2]]);
    assert.equal(item.outer, code.startsWith('688') ? 135.74 : 136);
    assert.equal(item.inner, code.startsWith('688') ? 106.26 : 106);
    assert.equal(item.limitUp, 10.45);
    assert.equal(item.limitDown, 8.55);
    assert.equal(item.pe, 15.01);
    assert.equal(item.pb, 3.45);
    assert.equal(item.cap, 712373000000);
    assert.equal(item.floatCap, 641606000000);
    assert.equal(item.ratio, 1.06);
  }
});

test('单侧无委托、无效档位和可选字段缺失保留空值', async () => {
  const run = load(url => response(url, ({qt}) => {
    qt[7] = '0'; qt[8] = '242';
    qt.splice(9, 10, ...'0 0 -- 22 9.97 0 9.96 7 9.95 -'.split(' '));
    qt[19] = '0.00'; qt[39] = '-1.53';
    qt.splice(44, 6, ...'N/A 0 -- - 0 nan'.split(' '));
  }));
  const item = (await run(['000333'], date))['000333'];
  const empty = [null, null];
  assert.deepEqual(item.bids, [empty, empty, empty, [9.96, 7], empty]);
  assert.deepEqual(item.asks, Array(5).fill(empty));
  assert.equal(item.outer, 0);
  assert.equal(item.pe, -1.53);
  for (const key of ['pb', 'cap', 'floatCap', 'limitUp', 'limitDown', 'ratio']) assert.equal(item[key], null);
});

test('盘中只显示可核实的点，科创板股数换手、无成交分钟、万元换元', async () => {
  const run = load(url => response(url, ({data, qt}) => {
    data.data = ['0930 10.5 121 1270.50', '0931 10.0 180 1860.50', '0932 10.0 180 1860.50'];
    qt[30] = '20261230093225'; qt[6] = '180'; qt[35] = ''; qt[57] = '0.18605';
    qt[9] = '0'; qt[19] = '--'; qt[38] = '';
  }));
  const item = (await run(['688001'], date))['688001'];
  assert.equal(item.amount, 1860.5);
  assert.equal(item.volume, 1.8);
  assert.equal(item.bid, null);
  assert.equal(item.ask, null);
  assert.equal(item.turnover, null);
  assert.deepEqual(item.points, [
    ['09:30', 10.5, 1.21, 10.5], ['09:31', 10, 0.59, 10.3361], ['09:32', 10, 0, 10.3361]
  ]);
});

test('日期错位、异股、停牌、分钟缺失、量价异常只跳过单只，不拼接或填补', async () => {
  const cases = [
    ({data}) => { data.date = '20261229'; },
    ({qt}) => { qt[30] = '20261229150101'; },
    ({qt}) => { qt[2] = '000099'; },
    ({qt}) => { qt[40] = 'S'; },
    ({data}) => { data.data.splice(36, 1); },
    ({data}) => { data.data[3] = data.data[2]; },
    ({data}) => { data.data[5] = '0935 10 1'; },
    ({data}) => { data.data[5] = '0935 10 x'; },
    ({data}) => { data.data[241] = '1500 10.5 242'; },
    ({qt}) => { qt[6] = 241; },
    ({qt}) => { qt[31] = -1; },
    ({qt}) => { qt[35] = '10/242/24200000'; },
    ({data, qt}) => { data.data.splice(241); qt[6] = 241; }
  ];
  const run = load(url => response(url, row => cases[+row.symbol.slice(2) - 1]?.(row)));
  const codes = cases.map((_, i) => String(i + 1).padStart(6, '0'));
  assert.deepEqual(Object.keys(await run([...codes, '600519'], date)), ['600519']);
});

test('主域名失败时切换，双域名失联时省略代码', async () => {
  const run = load(url => {
    if (url.includes('web.ifzq.') || url.endsWith('000001')) throw Error('offline');
    return response(url);
  });
  assert.deepEqual(Object.keys(await run(['600519', '000001'], date)), ['600519']);
  await assert.rejects(run(['600519'], '2026-12-32'));
  assert.deepEqual(await run([], date), {});
});

test('同时最多四个请求，取消后中止全部下载，不再发新请求', async () => {
  const controller = new AbortController();
  let started = 0, aborted = 0;
  const run = load((url, {signal}) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted++; reject(signal.reason); });
    if (++started === 4) setImmediate(() => controller.abort());
  }));
  const codes = ['600519', '688001', '920001', '000001', '000002'];
  await assert.rejects(run(codes, date, controller.signal), {name: 'AbortError'});
  await assert.rejects(run(codes, date, controller.signal), {name: 'AbortError'});
  assert.equal(started, 4);
  assert.equal(aborted, 4);
});
