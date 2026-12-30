function stockPage({$,num,pct,sign,amountText,money,esc,market,changeType}){
  const page=$('stockPage'),plot=stockPlot($,num,pct,sign);
  const compact=matchMedia('(max-width:880px)');
  const hasBook=()=>!page.classList.contains('hideBook');
  const book=visible=>{
    page.classList.toggle('hideBook',!visible);
    $('showBook').setAttribute('aria-pressed',String(visible))
  };
  let r,db,tick,type,job;
  const isMinute=()=>type==='five'||/^m\d/.test(type);
  function side(){
    const t=tick||{},prev=t.prev??r.q.daily.at(-2)?.[4],latest=t.points?.at(-1)?.[1]??r.price;
    const diff=Math.round((latest-prev)*100)/100,chg=prev?diff/prev*100:r.change;
    const amt=v=>v==null?'—':amountText(v);
    const quoteColor=v=>v==null?'':sign(v-prev);
    const val=(v,cls='')=>'<b class="'+cls+'">'+v+'</b>';
    const pair=(a,b,c,d)=>'<div class="pair"><em>'+a+'</em>'+b+(c?'<em>'+c+'</em>'+d:'')+'</div>';
    const level=(side,n)=>{
      const [price,volume]=t[side]?.[n]||[n===0?t[side==='asks'?'ask':'bid']:null,null];
      return '<div class="level"><em>'+(side==='asks'?'卖':'买')+'一二三四五'[n]+'</em>'+val(num(price),quoteColor(price))+val(amt(volume))+'</div>'
    };
    const ts=t.points?.at(-1)?.[0]||db.time,info=ts>='15:00'?'已收盘':'盘中';
    $('sTrade').textContent=db.date+' '+ts+' · '+info;
    $('sHeadline').innerHTML='<div class="qTitle">'+r.code+' <b>'+esc(r.name)+'</b></div>'+
      '<div class="qPrice '+sign(diff)+'"><strong>'+num(latest)+'</strong><span>'+(diff>0?'+':'')+num(diff)+'<br>'+pct(chg)+'</span></div>'+
      '<div class="statusRow"><em>'+info+'</em><time>'+db.date+' '+ts+'</time></div>';
    if(t.bids?.length===5&&t.asks?.length===5){
      const size=levels=>levels.reduce((s,v)=>s+(v[1]||0),0);
      const b=size(t.bids),a=size(t.asks),c=sign(b-a);
      $('sHeadline').innerHTML+='<div class="statusRow"><em>委比</em>'+val(pct(b+a?(b-a)/(b+a)*100:null),c)+'<em>委差</em>'+val(amt(b-a),c)+'</div>'
    }
    $('sBook').innerHTML=[4,3,2,1,0].map(n=>level('asks',n)).join('')+[0,1,2,3,4].map(n=>level('bids',n)).join('');
    const px=x=>val(num(x),quoteColor(x));
    const avg=t.points?.at(-1)?.[3];
    $('sStats').innerHTML=pair('最新',px(latest),'均价',px(avg))+
      pair('涨幅',val(pct(chg),sign(chg)),'涨跌',val(num(diff),sign(diff)))+
      pair('总手',val(amt(t.volume??r.volume)),'金额',val(amt(t.amount),'cash'))+
      pair('换手',val(t.turnover==null?'—':num(t.turnover)+'%'),'量比',val(num(t.ratio),t.ratio?sign(t.ratio-1):''))+
      pair('最高',px(t.high??r.high),'最低',px(t.low??r.low))+
      pair('今开',px(r.open),'昨收',val(num(prev)))+
      pair('涨停',px(t.limitUp),'跌停',px(t.limitDown))+
      pair('外盘',val(amt(t.outer),'up'),'内盘',val(amt(t.inner),'down'))+
      pair('市盈',val(num(t.pe)),'市净',val(num(t.pb)))+
      pair('总值',val(amt(t.cap)),'流值',val(amt(t.floatCap)));
    $('sFund').innerHTML=pair(db.years.at(-1)+' 归母净利润',val(money(r.profit)))+
      pair('同比增长',val(pct(r.growth),sign(r.growth)))+'<button id="sMoreFund">历年财报</button><button id="sMoreMA">均线对比</button>';
    $('sMoreFund').onclick=$('sFinance').onclick;
    $('sMoreMA').onclick=$('sCompare').onclick;
  }
  function showData(){
    const extra=db.periods?.[r.code];
    const isLine=type==='time'||type==='five';
    const lineData=isLine?Series.minutes(type,tick,extra):null;
    const bars=isLine?null:Series.candles(type,r.q,extra);
    const ok=!!(isLine?lineData?.points.length:bars?.length);
    $('sSource').textContent=(/^m\d/.test(type)&&r.code[0]==='9'?'东方财富':'腾讯证券')+' · 成交量单位为手';
    $('sMissing').hidden=ok;
    if(!ok){
      $('sMissing').firstElementChild.textContent=job?'正在加载行情…':db.date+' 暂无可核实的'+Series.names[type]+'行情';
      $('sRetry').hidden=!!job||!isMinute();
    }
    const source=isLine?'分时均价按当日成交额与成交量计算':isMinute()?'分钟线不复权，量价以各周期行情为准':'按前复权行情计算';
    const range=
        (lineData?.days.length>1?lineData.days[0].date+' 至 ':'')+db.date;
    const label=isLine?(type==='time'?'分时':'五日分时'):Series.names[type]+' · '+(isMinute()?'不复权':'前复权');
    if(isLine||!ok)$('sBasis').textContent=label+'　'+range;
    $('sBasis').title=source;
    if(!ok)$('sHint').textContent='';
    plot.show(type,bars,lineData);
    return ok
  }
  async function load(){
    job?.abort();
    const ctrl=job=new AbortController(),code=r.code,date=db.date;
    showData();
    try{
      const data=await fetchPeriods(code,date,ctrl.signal);
      if(ctrl.signal.aborted||r.code!==code||db.date!==date)return;
      const saved=(db.periods??={})[code]??={};
      if(data.m5?.length&&data.m5.at(-1)[0].startsWith(date)&&
        (db.time<'15:00'||data.m5.at(-1)[4]===r.price))saved.m5=data.m5;
      if(data.days?.length&&data.days.at(-1).date===date)saved.days=data.days;
    }catch{}finally{
      if(job===ctrl){job=null;if(isMinute())showData()}
    }
  }
  function period(next){
    type=next;
    for(const b of $('periodTabs').children)b.setAttribute('aria-pressed',b.dataset.period===type);
    document.title=r.name+' '+r.code+' · '+Series.names[type]+' · A股选股台';
    if(!showData()&&isMinute()&&!job)load()
  }
  $('periodTabs').innerHTML=Object.entries(Series.names).map(([k,name])=>'<button data-period="'+k+'" title="'+(k==='five'?'五日分时':name)+'">'+name+'</button>').join('');
  $('periodTabs').onclick=e=>{if(e.target.dataset.period)changeType(e.target.dataset.period)};
  $('sRetry').onclick=load;
  $('showBook').onclick=()=>book(!hasBook());
  compact.onchange=()=>book(!compact.matches);
  function favorite(active){
    $('sStar').classList.toggle('starred',active);
    $('sStar').setAttribute('aria-pressed',active);
    $('sStar').title=active?'移出自选':'加入自选';
    $('sStar').setAttribute('aria-label',$('sStar').title)
  }
  const cover=on=>{
    $('workspace').inert=on;
    document.querySelector('header').inert=on;
    page.hidden=!on
  };
  return {
    active:()=>!page.hidden, type:()=>type, favorite,
    open(record,data,next,i,n,starred){
      const first=page.hidden;
      if(first){cover(true);book(!compact.matches);$('toPool').focus({preventScroll:true})}
      if(first||r!==record||db!==data){
        job?.abort();job=null;
        r=record;db=data;tick=r.tick;
        $('sName').textContent=r.name;
        $('sCode').textContent=r.code;
        $('sSector').textContent=market(r.code)+' · '+(r.industry||'A股');
        $('quoteSide').scrollTop=0;side()
      }
      favorite(starred);
      $('sIndex').textContent=(i+1)+' / '+n;
      $('sPrev').disabled=i<=0;$('sNext').disabled=i>=n-1;
      period(next)
    },
    close(){job?.abort();job=null;type=null;cover(false)},
    minute(code,t){
      if(page.hidden||code!==r.code)return;
      tick=t;side();
      if(type==='time'||type==='five')showData()
    }
  }
}
