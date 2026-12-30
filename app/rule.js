// 与离线生成程序使用同一比较精度。JS 端独立核对快照中的全部候选。
const Rule = (() => {
  const periods={daily:[20,60,120,250], monthly:[20,30,60,90]};
  const scale=1e6;
  function rising(profits) {
    const v=profits.slice(-4);
    return v.length===4 && v.every((x,i)=>Number.isSafeInteger(x)&&(!i||x>v[i-1]));
  }
  function means(closes, windows) {
    if(!closes || closes.length<windows[3])return null;
    const values=closes.slice(-windows[3]).map(v=>typeof v==='number'?Math.round(v*scale):NaN);
    if(!values.every(Number.isSafeInteger))return null;
    const sums=windows.map(n=>values.slice(-n).reduce((a,b)=>a+b,0));
    return {pass:sums.every((v,i)=>!i||sums[i-1]*windows[i]>v*windows[i-1]),
      numbers:sums.map((v,i)=>v/(scale*windows[i]))};
  }
  function run(db,mode='order') {
    if(mode!=='order'&&mode!=='rise')throw Error('均线口径无效');
    const rise=mode==='rise';
    const list=[],pool=[],verdict={},stats={short:0,missing:0,annual:0,eligible:0};
    for(const c of Object.keys(db.stocks).sort()) {
      const [name,industry,profits]=db.stocks[c];
      if(!rising(profits)){
        const incomplete=profits.slice(-4).includes(null);
        if(incomplete)stats.annual++;
        verdict[c]=incomplete?'年报数据不足':'归母净利润未连续 3 年同比增长';
        continue;
      }
      pool.push(c);
      const q=db.quotes[c];
      if(!q){stats.missing++;verdict[c]='行情待核对';continue}
      const d=q.d||q.daily.map(r=>r[4]),m=q.m||q.monthly.map(r=>r[4]);
      const day=means(d,periods.daily),month=means(m,periods.monthly);
      const prevDay=means(d.slice(0,-1),periods.daily),prevMonth=means(m.slice(0,-1),periods.monthly);
      if(!day||!month||(rise&&(!prevDay||!prevMonth))){
        stats.short++;
        verdict[c]=(!month||(rise&&!prevMonth))?'月线不足 '+(rise?91:90)+' 根':'日线不足 '+(rise?251:250)+' 根';
        continue;
      }
      stats.eligible++;
      if(rise){
        // 每条均线只与自身上期数值比较，不比较不同周期的名次。
        const failures=[];
        for(const [label,windows,now,prev] of [
          ['日线',periods.daily,day,prevDay],['月线',periods.monthly,month,prevMonth]
        ]){
          const flat=windows.filter((n,i)=>now.numbers[i]<=prev.numbers[i]);
          if(flat.length)failures.push(label+' MA'+flat.join('、MA')+' 未高于上期');
        }
        if(failures.length){verdict[c]=failures.join('，');continue}
      }else if(!day.pass||!month.pass){
        verdict[c]=(!day.pass&&!month.pass?'日线和月线':!day.pass?'日线':'月线')+'未呈多头排列';
        continue;
      }
      if(!q.daily||!q.monthly||q.daily.at(-1)[0]!==db.date||q.monthly.at(-1)[0]!==db.date||d.at(-1)!==m.at(-1))throw Error('入选股票行情校验失败');
      const price=d.at(-1),profit=profits.at(-1),prev=profits.at(-2);
      const growth=prev?(profit-prev)/Math.abs(prev)*100:null;
      const trend=d.at(-20)>0?(price/d.at(-20)-1)*100:null;
      list.push({code:c,name,industry,profits,q,price,profit,change:q.change,growth,trend,
        day:day.numbers,month:month.numbers,prevDay:prevDay?.numbers,prevMonth:prevMonth?.numbers});
      verdict[c]='已入选';
    }
    const expected=rise?db.risingHits:db.hits;
    if(expected && expected.join(',')!==list.map(x=>x.code).join(','))throw Error('均线复算与快照不一致');
    return {list,pool,verdict,stats,mode};
  }
  function both(db){
    return {order:run(db,'order'),rise:run(db,'rise')}
  }
  function compact(next,models){
    next.hits=models.order.list.map(r=>r.code);
    next.risingHits=models.rise.list.map(r=>r.code);
    const hits=new Set([...next.hits,...next.risingHits]);
    for(const c of models.order.pool){
      const q=next.quotes[c];
      if(q&&!hits.has(c)&&q.daily){
        next.quotes[c]={d:q.daily.slice(-251).map(r=>r[4]),m:q.monthly.slice(-91).map(r=>r[4])}
      }
    }
  }
  return {periods,run,both,compact,rising,means,scale};
})();
