// 图表使用独立序列，切换周期不会修改筛选所用的原始行情。
const Series=(()=>{
  const names={time:'分时',five:'5日',m5:'5分钟',m15:'15分钟',m30:'30分钟',m60:'60分钟',day:'日线',week:'周线',month:'月线',quarter:'季线',year:'年线'};
  function grouped(source,key){
    const output=[];
    let group;
    for(const row of source){
      const [stamp,o,h,l,c,v]=row;
      const k=key(stamp);
      if(k!==group){
        output.push(row.slice(0,6));
        group=k;
      }else{
        const bar=output.at(-1);
        bar[0]=stamp;
        bar[2]=Math.max(bar[2],h);
        bar[3]=Math.min(bar[3],l);
        bar[4]=c;
        bar[5]=Math.round((bar[5]+v)*100)/100
      }
    }
    return output
  }
  function candles(type,q,intraday){
    if(type==='day')return q.daily;
    if(type==='month')return q.monthly;
    if(type==='week'){
      // 周一为周起点，按 UTC 天数分组，跨年周不会被拆开。
      const bars=grouped(q.daily,d=>Math.floor((Date.parse(d)/86400000+3)/7));
      return new Date(q.daily[0][0]).getUTCDay()===1?bars:bars.slice(1)
    }
    if(type==='quarter'||type==='year'){
      const months=type==='quarter'?3:12;
      const bars=grouped(q.monthly,d=>d.slice(0,4)+'/'+Math.floor((+d.slice(5,7)-1)/months));
      return (+q.monthly[0][0].slice(5,7)-1)%months?bars.slice(1):bars
    }
    const source=intraday?.m5||[],n=Number(type.slice(1));
    if(n===5)return source;
    return grouped(source,stamp=>{
      const t=+stamp.slice(11,13)*60 + +stamp.slice(14,16);
      const start=t<=690?570:780;
      return stamp.slice(0,10)+'/'+start+'/'+Math.floor((t-start-1)/n)
    })
  }
  function minutes(type,tick,extra){
    const days=type==='time'?[]:[...(extra?.days||[])];
    if(tick?.points?.length){
      if(days.at(-1)?.date===tick.date)days.pop();
      days.push(tick)
    }
    if(days.length!==(type==='time'?1:5))return null;
    const points=[],slots=[];
    days.forEach((day,j)=>{
      day.points.forEach(([hm,price,vol,avg],i)=>{
        slots.push(241*j+i);
        points.push([day.date+' '+hm,price,price,price,price,vol,avg,day.prev])
      })
    });
    return {days,points,slots}
  }
  function average(data,n,k=4){
    const scale=k===5?100:1e6;
    let sum=0;
    return data.map((r,i)=>{
      sum+=Math.round(r[k]*scale);
      if(i>=n)sum-=Math.round(data[i-n][k]*scale);
      return i+1<n?null:sum/(n*scale)
    })
  }
  function macd(data){
    let fast=data[0]?.[4],slow=fast,dea=0;
    const dif=[],signal=[],hist=[];
    for(const row of data){
      fast+=(row[4]-fast)*2/13;
      slow+=(row[4]-slow)*2/27;
      const d=fast-slow;
      dea+=(d-dea)*2/10;
      dif.push(d);signal.push(dea);hist.push((d-dea)*2)
    }
    return {dif,signal,hist}
  }
  return {names,candles,minutes,macd,average}
})();
