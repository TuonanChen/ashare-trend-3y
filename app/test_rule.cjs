// node --test app/test_rule.cjs。只使用内存数据，两个口径共享同一份行情。
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const Rule = new Function(readFileSync(join(__dirname, 'rule.js'), 'utf8') + '\nreturn Rule;')();

const DATE = '2026-12-30';
const DAY = [20, 60, 120, 250], MONTH = [20, 30, 60, 90];
const modes = ['order', 'rise'];
const up = (length, last = 10) => [...Array(length - 1).fill(9), last];
const flat = length => Array(length).fill(10);
const codes = result => result.list.map(x => x.code);

function bars(values, monthly) {
  const date = new Date(DATE);
  return values.slice().reverse().map(close => {
    const row = [date.toISOString().slice(0, 10), close, close, close, close, 100];
    if (monthly) date.setUTCDate(0);
    else date.setUTCDate(date.getUTCDate() - 1);
    while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() - 1);
    return row;
  }).reverse();
}

function market(...specs) {
  const db = {date: DATE, years: [2022, 2023, 2024, 2025], stocks: {}, quotes: {}};
  specs.forEach(({d = up(251), m = up(91), profits = [1, 2, 3, 4]}, i) => {
    const code = String(i + 1).padStart(6, '0');
    db.stocks[code] = [code, '', profits];
    db.quotes[code] = {daily: bars(d, false), monthly: bars(m, true), change: 0};
  });
  return db;
}

test('两种模式都只看最近四份年报，连续三次同比严格增加', () => {
  const db = market(...[
    [1, 2, 3, 4], [-4, -3, -2, -1], [-2, -1, 0, 1],
    [4, 2, 3, 4], [1, 3, 2, 4], [1, 2, 4, 3],
    [1, 1, 3, 4], [1, 2, 2, 4], [1, 2, 3, 3],
    [1, null, 3, 4], [1, 2, 3, null], [2, 3, 4]
  ].map(profits => ({profits})));
  const longer = market({profits: [99, 1, 2, 3, 4]}, {profits: [0, 1, null, 3, 4]});
  longer.years.unshift(2021);
  for (const mode of modes) {
    const run = Rule.run(db, mode);
    assert.deepEqual(codes(run), ['000001', '000002', '000003']);
    assert.deepEqual(run.pool, codes(run));
    assert.deepEqual(codes(Rule.run(longer, mode)), ['000001']);
  }
});

test('切换时不叠加条件，不改变快照，默认多头排列，两个名单分别核验', () => {
  // 末价低于所有离开窗口的价格，四条均线都在下降，当前依然严格多头排列。
  const orderOnly = n => [...Array.from({length: n}, (_, i) => i + 1), 0.5];
  // 倒数第 23 根的高价令第二条均线超过 MA20。末价虽低于前一根，但八条均线都在上升。
  function riseOnly(n) {
    const v = up(n);
    v[n - 23] = 50;
    v[n - 2] = 11;
    return v;
  }
  const db = market(
    {d: orderOnly(250), m: orderOnly(90)},
    {d: riseOnly(251), m: riseOnly(91)},
    {}, {d: flat(251)}, {m: flat(91)}, {d: flat(251), m: flat(91)}
  );
  db.hits = ['000001', '000003'];
  db.risingHits = ['000002', '000003'];
  const original = structuredClone(db);
  assert.deepEqual(codes(Rule.run(db)), db.hits);
  const first = Rule.run(db, 'order');
  const second = Rule.run(db, 'rise');
  assert.deepEqual(codes(second), db.risingHits);
  assert.deepEqual(codes(first), db.hits);
  assert.deepEqual(second.pool, first.pool);
  assert.notEqual(first.verdict['000001'], second.verdict['000001']);
  assert.deepEqual(codes(Rule.run(db, 'order')), db.hits);
  assert.deepEqual(db, original);
  assert.throws(() => Rule.run({...db, hits: []}, 'order'));
  assert.throws(() => Rule.run({...db, risingHits: []}, 'rise'));
  assert.throws(() => Rule.run(db, 'unknown'));

  // 模拟在线更新后的压缩，两个名单的并集必须保留完整 K 线。
  delete db.hits;
  delete db.risingHits;
  Rule.compact(db, Rule.both(db));
  assert.deepEqual(db.hits, original.hits);
  assert.deepEqual(db.risingHits, original.risingHits);
  for (const id of ['000001', '000002', '000003']) {
    assert.deepEqual(db.quotes[id], original.quotes[id]);
  }
  assert.equal(db.quotes['000004'].d.length, 251);
  assert.equal(db.quotes['000004'].m.length, 91);
  for (const mode of modes) {
    assert.deepEqual(Rule.run(db, mode).verdict, Rule.run(original, mode).verdict);
  }
});

test('排列需要 250 日和 90 月，上升需要 251 日和 91 月，两周期各自卡边界', () => {
  const db = market({}, {d: up(250)}, {m: up(90)}, {d: up(249)}, {m: up(89)}, {});
  delete db.quotes['000006'];
  const order = Rule.run(db, 'order'), rise = Rule.run(db, 'rise');
  assert.deepEqual(codes(order), ['000001', '000002', '000003']);
  assert.deepEqual(codes(rise), ['000001']);
  assert.equal(order.stats.short, 2);
  assert.equal(rise.stats.short, 4);
  for (const result of [order, rise]) assert.equal(result.stats.missing, 1);
});

for (const [key, frame, periods] of [['d', '日', DAY], ['m', '月', MONTH]]) {
  test(frame + '线任意相邻两条均线持平或倒置均不能通过排列', () => {
    for (let i = 0; i < 3; i++) {
      for (const delta of [0, 1]) {
        const target = [24, 22, 20, 18];
        target[i + 1] = target[i] + delta;
        const v = up(periods.at(-1) + 1);
        for (const [j, n] of periods.entries()) {
          v[v.length - n] += target[j] * n - v.slice(-n).reduce((a, b) => a + b);
        }
        assert.deepEqual(codes(Rule.run(market({[key]: v}), 'order')), [],
          'MA' + periods[i] + ' <= MA' + periods[i + 1]);
      }
    }
  });

  test(frame + '线单独一条均线持平或下降即失败，准确使用上一有效周期', () => {
    for (const n of periods) {
      for (const previous of [9.999, 10, 10.001]) {
        const v = up(periods.at(-1) + 5);
        // 对 n 期均线，只改变上一窗口移出的那一根。更早的三根高价不应影响比较。
        v.fill(1000, 0, 3);
        v[v.length - 1 - n] = previous;
        const result = Rule.run(market({[key]: v}), 'rise');
        assert.deepEqual(codes(result), previous < 10 ? ['000001'] : [], 'MA' + n + ' / ' + previous);
      }
    }
  });
}

test('展示精度下相等时仍按未舍入的八条均线判断', () => {
  const db = market({d: up(251, 9.001), m: up(91, 9.001)});
  for (const mode of modes) {
    const [item] = Rule.run(db, mode).list;
    assert.ok(item);
    assert.deepEqual(item.prevDay, [9, 9, 9, 9]);
    assert.deepEqual(item.prevMonth, [9, 9, 9, 9]);
    for (const [means, periods] of [[item.day, DAY], [item.month, MONTH]]) {
      assert.equal(means.length, 4);
      means.forEach((value, i) => {
        assert.equal(value.toFixed(2), '9.00');
        assert.ok(Math.abs(value - (9 + 0.001 / periods[i])) < 1e-12);
      });
    }
  }
});

test('两种模式都拒绝混用不同交易日或不同末价的日月行情', () => {
  for (const mode of modes) {
    const db = market({}), last = db.quotes['000001'].monthly.at(-1);
    last[0] = '2026-12-29';
    assert.throws(() => Rule.run(db, mode));
    last[0] = DATE;
    last[4] = 10.01;
    assert.throws(() => Rule.run(db, mode));
  }
});
