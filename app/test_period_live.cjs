// node --test app/test_period_live.cjs，测试只用内存中的行情响应。
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const source = readFileSync(join(__dirname, 'period-live.js'), 'utf8');
const load = fetch => new Function('fetch', source + '\nreturn fetchPeriods;')(fetch);
const target = '2026-12-30';
const dates = ['20261224', '20261225', '20261228', '20261229', '20261230'];
const iso = d => d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6);
function clock(i) {
  const m = 570 + i + (i > 120 ? 90 : 0);
  return String(Math.floor(m / 60) * 100 + m % 60).padStart(4, '0');
}
function fixture(url, edit) {
  const parsed = new URL(url);
  const east = parsed.hostname === 'push2his.eastmoney.com';
  const symbol = east ? 'bj' + parsed.searchParams.get('secid').slice(2) :
    parsed.searchParams.get('code') || parsed.searchParams.get('param').split(',')[0];
  const code = symbol.slice(2), divisor = code.startsWith('688') ? 100 : 1;
  const qt = [];
  qt[2] = code; qt[3] = '10'; qt[30] = '20261230160101';
  const node = {qt: {[symbol]: qt}};
  if (url.includes('day/query')) {
    node.data = dates.slice().reverse().map(date => {
      const data = Array.from({length: 241}, (_, i) =>
        clock(i) + ' 10.00 ' + ((i + 1) * divisor) + (symbol.startsWith('bj') ? '' : ' ' + ((i + 1) * 1000)));
      data.splice(121, 0, '1300 10.00 ' + 121 * divisor);
      data.push('1506 10.00 ' + 249 * divisor);
      return {date, prec: '9.21', data};
    });
  } else {
    // 分时只出现 10 元，真实 K 线的高、低和开盘价均不同。
    node.m5 = dates.flatMap(d => Array.from({length: 48}, (_, j) =>
      [d + clock(5 * (j + 1)), '9.80', '10.00', '10.21', '9.49', String(5 * divisor)]));
  }
  edit?.(node, qt);
  if (east) {
    const klines = node.m5.map(([key, ...r]) =>
      [iso(key.slice(0, 8)) + ' ' + key.slice(8, 10) + ':' + key.slice(10), ...r, '5100'].join(','));
    return {ok: true, json: async () => ({rc: 0, data: {code, market: 0, klines}})};
  }
  return {ok: true, json: async () => ({code: 0, data: {[symbol]: node}})};
}

test('沪深北均只请求两次，五日升序，去除午休及盘后，K 线保留接口原始高低价', async () => {
  for (const code of ['000333', '600519', '688018', '920001']) {
    const urls = [];
    const run = load(url => { urls.push(url); return fixture(url); });
    const {m5, days} = await run(code, target);
    assert.equal(urls.length, 2);
    if (code === '920001') {
      assert.match(urls[0], /secid=0\.920001.*klt=5&fqt=0&end=20261230&lmt=240/);
    }
    assert.equal(m5.length, 240);
    assert.deepEqual(m5[0], ['2026-12-24 09:35', 9.8, 10.21, 9.49, 10, 5]);
    assert.equal(m5[23][0], '2026-12-24 11:30');
    assert.equal(m5[24][0], '2026-12-24 13:05');
    assert.equal(m5.at(-1)[0], target + ' 15:00');
    assert.deepEqual(days.map(d => d.date), dates.map(iso));
    for (const {prev, points} of days) {
      assert.equal(prev, 9.21);
      assert.equal(points.length, 241);
      const avg = code === '920001' ? null : 10;
      assert.deepEqual(points[0], ['09:30', 10, 1, avg]);
      assert.deepEqual(points[120], ['11:30', 10, 1, avg]);
      assert.deepEqual(points[121], ['13:01', 10, 1, avg]);
      assert.deepEqual(points.at(-1), ['15:00', 10, 1, avg]);
    }
  }
});

test('科创板按股换手，当前交易日只取实际已发布的部分，累计均价按金额计算', async () => {
  const run = load(url => fixture(url, (node, qt) => {
    qt[30] = '20261230093500';
    if (node.data) {
      node.data[0].data.splice(6);
      node.data[0].data[0] = '0930 10.50 121 1270.50';
      node.data[0].data[1] = '0931 10.00 180 1860.50';
    } else {
      node.m5.splice(-47);
      node.m5.at(-1)[5] = '612';
    }
  }));
  const {m5, days} = await run('688018', target);
  assert.equal(m5.length, 193);
  assert.equal(m5.at(-1)[5], 6.12);
  assert.equal(days.at(-1).points.length, 6);
  assert.deepEqual(days.at(-1).points[1], ['09:31', 10, 0.59, 10.3361]);
});

test('指定历史日不混入后续日期，缺失目标交易日时不拿旧数据顶替', async () => {
  const run = load(url => fixture(url));
  const result = await run('600519', '2026-12-29');
  assert.equal(result.days.length, 4);
  assert.equal(result.days.at(-1).date, '2026-12-29');
  assert.equal(result.m5.length, 192);
  assert.equal(result.m5.at(-1)[0], '2026-12-29 15:00');
  assert.deepEqual(await run('600519', '2026-12-31'), {m5: [], days: []});
  await assert.rejects(run('000001,600519', target));
  await assert.rejects(run('000001', '2026-12-27'));
  await assert.rejects(run('000001', '2026-02-31'));
});

test('单项网络失败时保留另一项，不从分时合成 K 线', async () => {
  for (const missing of ['m5', 'days']) {
    const urls = [];
    const run = load(url => {
      urls.push(url);
      if (url.includes(missing === 'm5' ? 'mkline' : 'day/query')) throw Error('offline');
      return fixture(url);
    });
    const result = await run('000333', target);
    assert.equal(urls.length, 3);
    assert.deepEqual(result[missing], []);
    assert.equal(result[missing === 'm5' ? 'days' : 'm5'].length, missing === 'm5' ? 5 : 240);
  }
});

test('主域名不可用会重试备用域名，缺失或错误数据不会向前补齐', async () => {
  const run = load(url => {
    if (url.includes('//ifzq.')) return {ok: false};
    return fixture(url, node => {
      if (node.m5) node.m5[49][3] = '9.51';
      else node.data[1].data.splice(8, 1);
    });
  });
  const {m5, days} = await run('000333', target);
  assert.equal(m5.length, 192);
  assert.ok(m5.every(r => !r[0].startsWith('2026-12-25')));
  assert.equal(days.length, 4);
  assert.ok(days.every(r => r.date !== '2026-12-29'));
});

test('异股、收盘价不符、末根缺失、负成交量、累计量倒退均不展示', async () => {
  for (const edit of [
    (_, qt) => { qt[2] = '000099'; },
    (_, qt) => { qt[3] = '10.01'; },
    node => { if (node.m5) node.m5.pop(); else node.data[0].data.splice(-2); },
    node => { if (node.m5) node.m5.at(-1)[5] = '-1'; else node.data[0].data[10] = '0940 10 5'; }
  ]) {
    const run = load(url => fixture(url, edit));
    assert.deepEqual(await run('600519', target), {m5: [], days: []});
  }
});

test('中止两个并行请求后不再重试', async () => {
  const controller = new AbortController();
  let requests = 0, aborted = 0;
  const run = load((url, {signal}) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted++; reject(signal.reason); });
    if (++requests === 2) setImmediate(() => controller.abort());
  }));
  await assert.rejects(run('000333', target, controller.signal), {name: 'AbortError'});
  await assert.rejects(run('000333', target, controller.signal), {name: 'AbortError'});
  assert.equal(requests, 2);
  assert.equal(aborted, 2);
});
