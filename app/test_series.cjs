const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const zlib=require('node:zlib');
const source=file=>fs.readFileSync(path.join(__dirname,file),'utf8');
const Series=new Function(source('series.js')+'\nreturn Series;')();
const Rule=new Function(source('rule.js')+'\nreturn Rule;')();

test('周线按周一分组，跨年一周、休市日及未完结周处理一致',()=>{
  const daily=[['2026-12-28',2,5,1,3,200],['2026-12-31',3,6,3,5,250],['2027-01-01',5,9,4,8,90],['2027-01-05',8,8,4,4,151]];
  const output=Series.candles('week',{daily});
  assert.deepEqual(output,[['2027-01-01',2,9,1,8,540],daily[3]]);
  assert.equal(daily[0][0],'2026-12-28')
});

test('季年线保留当前未完结周期，去掉截断的年初记录',()=>{
  const monthly=['2024-12-31','2025-01-31','2025-02-28','2025-03-31','2025-04-30','2026-01-30'].map((d,i)=>[d,i+2,i+3,i+1,i+2,300]);
  assert.deepEqual(Series.candles('quarter',{monthly}),[['2025-03-31',3,6,2,5,900],monthly[4],monthly[5]]);
  assert.deepEqual(Series.candles('year',{monthly}),[['2025-04-30',3,7,2,6,1200],monthly[5]])
});

test('严格按午休和交易日划分，未走完的分钟 K 线只使用已有部分',()=>{
  const rows=['2026-12-29 11:25','2026-12-29 11:30','2026-12-29 13:05','2026-12-29 13:10','2026-12-30 09:35'].map((d,i)=>[d,i+2,i+3,i+1,i+2,1.22]);
  for(const name of ['m15','m30','m60']){
    assert.deepEqual(Series.candles(name,null,{m5:rows}),[['2026-12-29 11:30',2,4,1,3,2.44],['2026-12-29 13:10',4,6,3,5,2.44],rows[4]]);
    assert.deepEqual(Series.candles(name,null,{}),[])
  }
});

test('MACD (12,26,9) 与同周期收盘价序列一致，不前移数据',()=>{
  const bars=[2,3,1,1].map(n=>['',n,n,n,n,15]);
  const {dif,signal,hist}=Series.macd(bars);
  assert.equal(dif[0],0);
  assert.ok(Math.abs(dif[1]-(2/13-2/27))<1e-12);
  assert.equal(signal[1],dif[1]*2/10);
  assert.equal(hist[1],(dif[1]-signal[1])*2);
  assert.deepEqual(Series.average(bars,3),[null,null,2,5/3]);
  assert.deepEqual(Series.average(bars,3,5),[null,null,15,15])
});

test('快照中每只入选股的多周期价格、均线和买卖盘口与筛选结果一致',t=>{
  const file=path.join(__dirname,'..','index.html');
  if(!fs.existsSync(file))return t.skip('未生成快照');
  const data=/<script id="snapshot"[^>]+>(.*?)<\/script>/.exec(fs.readFileSync(file,'utf8'))[1];
  const db=JSON.parse(zlib.gunzipSync(Buffer.from(data,'base64')));
  const result=Rule.both(db);
  const hits=new Map([...result.order.list,...result.rise.list].map(row=>[row.code,row]));
  let verified=0;
  for(const [code,row] of hits){
    const q=row.q,tick=db.ticks[code],ext=db.periods[code];
    assert.deepEqual(Rule.periods.daily.map(n=>Series.average(q.daily,n).at(-1)),row.day);
    assert.deepEqual(Rule.periods.monthly.map(n=>Series.average(q.monthly,n).at(-1)),row.month);
    for(const period of ['week','month','quarter','year']){
      const bars=Series.candles(period,q);
      assert.equal(bars.at(-1)[0],db.date);
      assert.equal(bars.at(-1)[4],row.price)
    }
    if(!tick||!ext?.m5||ext?.days?.length!==5||db.time<'15:00')continue;
    assert.equal(tick.asks.length,5);assert.equal(tick.bids.length,5);
    if(tick.high!=null)assert.equal(tick.high,q.daily.at(-1)[2],code);
    if(tick.low!=null)assert.equal(tick.low,q.daily.at(-1)[3],code);
    const five=Series.minutes('five',tick,ext);
    assert.equal(five.points.length,1205);assert.equal(five.points.at(-1)[4],row.price);
    for(const n of [5,15,30,60]){
      const bars=Series.candles('m'+n,q,ext);
      assert.equal(bars.length,5*240/n,code);
      for(const [i,b] of bars.entries()){
        const slice=ext.m5.slice(i*n/5,(i+1)*n/5);
        assert.equal(b[0],slice.at(-1)[0]);
        assert.equal(b[1],slice[0][1]);
        assert.equal(b[2],Math.max(...slice.map(v=>v[2])));
        assert.equal(b[3],Math.min(...slice.map(v=>v[3])));
        assert.equal(b[4],slice.at(-1)[4]);
        assert.ok(Math.abs(b[5]-slice.reduce((s,v)=>s+v[5],0))<.00001);
        assert.equal(b[4],five.points[Math.floor(i*n/240)*241+(i%(240/n)+1)*n][4])
      }
    }
    verified++;
  }
  t.diagnostic('收盘数据完整 '+verified+'/'+hits.size);
  if(db.date==='2026-12-30'&&db.time>='15:00')assert.equal(verified,hits.size)
});
