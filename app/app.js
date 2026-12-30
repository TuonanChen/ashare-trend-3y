(() => {
'use strict';
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[<>&"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon=id=>'<svg class="icon" aria-hidden="true"><use href="#i-'+id+'"/></svg>';
const numbers=new Map();
function num(n,d=2){
  if(n==null)return '—';
  if(!numbers.has(d))numbers.set(d,new Intl.NumberFormat('zh-CN',{minimumFractionDigits:d,maximumFractionDigits:d}));
  return numbers.get(d).format(n)
}
const pct=n=>n==null?'—':(n>0?'+':'')+num(n)+'%';
const sign=n=>n>0?'up':n<0?'down':'';
const money=n=>Math.abs(n)>=1e10?num(n/1e10)+'亿':num(n/1e6)+'万';
const market=c=>c[0]==='6'?'沪':c[0]==='9'?'北':'深';
const chart=charts($,num,pct,sign);
const mobile=matchMedia('(max-width:609px)');
const key='profit-ma-stars-v1';
let favorites=new Set();
try{favorites=new Set(JSON.parse(localStorage.getItem(key)||'[]'))}catch{}
const modeNames={order:'多头排列',rise:'逐条上升'};
const hashMode=()=>location.hash.split('/')[0]==='#rise'?'rise':'order';
let mode=hashMode(),models,model,db,visible=[],favoriteView=false,selected='',sortKey='code',dir=1,request=null,timer;
const detail=stockPage({$,num,pct,sign,amountText,money,esc,market,changeType:next=>openStock(selected,next)});
function toast(text){
  clearTimeout(timer);
  $('toast').hidden=false;$('toast').textContent=text;
  timer=setTimeout(()=>$('toast').hidden=true,3600)
}
function star(code){
  const on=favorites.has(code);
  const title=on?'移出自选':'加入自选';
  return '<button data-star="'+code+'" aria-label="'+esc(db.stocks[code][0])+title+'" title="'+title+'" aria-pressed="'+on+'" class="'+(on?'starred':'')+'">'+icon('star')+'</button>'
}

function amountText(v){
  if(v==null)return '—';
  return v>=1e8?num(v/1e8)+'亿':v>=1e4?num(v/1e4)+'万':num(v,Number.isInteger(v)?0:2)
}
function attachQuote(r){
  const t=db.ticks?.[r.code],p=t?.date===db.date?t.points:null;
  const [date,open,high,low,close,volume]=r.q.daily.at(-1);
  const fields=p?.length?t:null, prev=fields?.prev??null;
  // 两个取数模块都要求从 09:30 起交易分钟连续，扣除午休。
  const speed=p?.length>5?(p.at(-1)[1]/p.at(-6)[1]-1)*100:null;
  Object.assign(r,{tick:fields,volume:fields?.volume??volume,amount:fields?.amount??null,
      minuteVolume:p?.at(-1)?.[2]??null,delta:prev==null?null:Math.round((close-prev)*100)/100,
      bid:fields?.bid??null,ask:fields?.ask??null,turnover:fields?.turnover??null,
      prev,speed,open,high,low});
}
function row(r,i){
  const priceCell=x=>'<td class="'+(x==null||r.prev==null?'':sign(x-r.prev))+'">'+num(x)+'</td>';
  const move=x=>'<td class="'+sign(x)+'">'+num(x)+'</td>';
  const total=(x,u)=>'<td title="'+(x==null?'暂缺':num(x,Number.isInteger(x)?0:2)+' '+u)+'">'+amountText(x)+'</td>';
  const href='#'+mode+'/'+r.code+'/time';
  return '<tr data-c="'+r.code+'" tabindex="0" aria-selected="'+(r.code===selected)+'" class="'+(r.code===selected?'active':'')+'">'+
    '<td>'+(i+1)+'</td><td><a href="'+href+'" title="查看个股行情">'+r.code+'</a></td><td><div class="stockCell"><a class="stockName" href="'+href+'" title="'+esc(r.name)+' · 查看个股行情">'+esc(r.name)+'</a>'+star(r.code)+'</div></td>'+
    '<td class="'+sign(r.change)+'">'+num(r.price)+'</td>'+move(r.change)+move(r.delta)+
    total(r.volume,'手')+total(r.amount,'元')+'<td>'+num(r.turnover)+'</td>'+priceCell(r.bid)+priceCell(r.ask)+total(r.minuteVolume,'手')+
    move(r.speed)+priceCell(r.open)+priceCell(r.high)+priceCell(r.low)+'<td>'+num(r.prev)+'</td>'+
    '<td title="'+num(r.profit/1e6)+' 万元">'+money(r.profit)+'</td>'+move(r.growth)+'<td>'+esc(r.industry||'—')+'</td></tr>'
}

function choose(c,open=false,scroll=false){
  const idx=visible.findIndex(r=>r.code===c),r=visible[idx];
  selected=r?c:'';
  for(const item of $('rows').children){
    const active=item.dataset.c===selected;
    item.classList.toggle('active',active);item.setAttribute('aria-selected',active);
    if(active&&scroll){
      const offset=item.getBoundingClientRect(),book=$('book').getBoundingClientRect();
      const headerHeight=$('columns').offsetHeight;
      if(offset.top<book.top+headerHeight)$('book').scrollTop+=offset.top-book.top-headerHeight;
      else if(offset.bottom>book.bottom)$('book').scrollTop+=offset.bottom-book.bottom;
    }
  }
  $('detail').hidden=!r;$('blank').hidden=!!r;
  if(!r){clearTimeout(minuteTimer);minuteController?.abort();closeDetail();chart.show(null);return}

  $('name').textContent=r.name;
  $('ticker').textContent=c;
  $('sector').textContent=market(c)+'市'+(r.industry?' · '+r.industry:'');
  if(market(c)==='北')$('sector').textContent='北交所'+(r.industry?' · '+r.industry:'');
  $('price').textContent=num(r.price);$('pct').textContent=pct(r.change);
  $('price').parentElement.className='quote '+sign(r.change);
  const on=favorites.has(c);
  $('fav').innerHTML=icon('star');$('fav').classList.toggle('starred',on);
  $('fav').setAttribute('aria-pressed',on);$('fav').title=on?'移出自选':'加入自选';$('fav').setAttribute('aria-label',$('fav').title);
  $('index').textContent=(idx+1)+' / '+visible.length;
  $('prev').disabled=idx<=0;$('next').disabled=idx>=visible.length-1;
  $('profitTitle').textContent=r.name+' · 年报';
  chart.show(r,db.years);
  queueMinute(r);
  if(open)openStock(c)
}
function render(reset=true){
  if(!model)return;
  const query=$('query').value.toUpperCase().replace(/\s/g,'');
  const fav=model.list.filter(r=>favorites.has(r.code));
  const group=favoriteView?fav:model.list;
  visible=group.filter(r=>!query||r.code.includes(query)||r.name.toUpperCase().includes(query));
  visible.sort((a,b)=>{
    const x=a[sortKey],y=b[sortKey];
    if(sortKey==='name'||sortKey==='industry')return String(x||'').localeCompare(String(y||''),'zh-Hans-CN')*dir;
    return (x===y?0:x==null?1:y==null?-1:(x>y?1:-1)*dir)||a.code.localeCompare(b.code)
  });
  const active=visible.find(r=>r.code===selected);
  if(!active||reset)selected=visible[0]?.code||'';
  $('favTab').setAttribute('aria-pressed',favoriteView);
  $('favCount').textContent=fav.length||'';
  $('listTitle').textContent=favoriteView?'自选':'股票池';
  $('count').textContent=visible.length;
  $('copy').disabled=$('csv').disabled=!visible.length;
  $('rows').innerHTML=visible.map(row).join('');
  for(const b of document.querySelectorAll('[data-sort]')){
    b.parentNode.setAttribute('aria-sort',sortKey===b.dataset.sort?dir===1?'ascending':'descending':'none')
  }
  $('empty').hidden=visible.length>0;
  if(!visible.length){
    const found=query&&Object.keys(db.stocks).find(c=>c===query||db.stocks[c][0].toUpperCase()===query);
    if(found&&!favoriteView)$('empty').innerHTML='<strong>'+esc(db.stocks[found][0])+'　'+found+'</strong>'+model.verdict[found];
    else if(query)$('empty').textContent='当前名单中没有匹配的股票';
    else if(favoriteView)$('empty').innerHTML='<strong>暂无入选自选股</strong>点股票名称旁的星标，即可在这里查看';
    else $('empty').textContent='本次没有股票同时满足全部条件';
  }
  $('scope').textContent=(query?'找到 '+visible.length+' 只 · ':'')+(favoriteView?'仅显示本期入选自选股':'沪深北 A 股 '+num(Object.keys(db.stocks).length,0)+' 只');
  $('report').textContent='归母净利润连续 3 年递增 · '+db.years.slice(-3).join(' / ');
  if(reset)$('book').scrollTop=0;
  choose(selected)
}
function switchTab(fav){
  favoriteView=fav;$('query').value='';render()
}
function setMode(next){
  if(!models)return;
  const changed=mode!==next;
  mode=next;
  model=models[mode];
  document.body.classList.toggle('rising',mode==='rise');
  document.title='A股选股台 · '+modeNames[mode];
  for(const key of ['order','rise']){
    $(key+'Mode').setAttribute('aria-pressed',mode===key);
    $(key+'Count').textContent=models[key].list.length;
  }
  $('detailRule').title='年报递增 '+model.pool.length+' 只，均线数据完整 '+model.stats.eligible+' 只'+(model.stats.missing?'，待核 '+model.stats.missing+' 只':'');
  if(changed){
    closeDetail();
    $('book').scrollTop=0;
  }
  render(false);
  if(changed&&selected)choose(selected,false,true)
}
function compare(){
  const r=visible.find(row=>row.code===selected);
  if(!r)return;
  const block=(isDay)=>{
    const data=isDay?r.q.daily:r.q.monthly;
    const windows=isDay?Rule.periods.daily:Rule.periods.monthly;
    const current=isDay?r.day:r.month;
    const values=data.slice(0,-1).map(row=>Math.round(row[4]*Rule.scale));
    const old=windows.map(n=>values.length<n?null:values.slice(-n).reduce((x,y)=>x+y,0)/(Rule.scale*n));
    const heading=isDay?'日':'月';
    const rows=windows.map((n,i)=>{
      const a=current[i],b=old[i],delta=b==null?null:a-b;
      const precision=delta&&Math.abs(delta)<.0001?6:4;
      const diff=delta==null?'—':(delta>0?'+':'')+num(delta,precision);
      return '<tr><td>MA'+n+'</td><td>'+num(a,precision)+'</td><td>'+num(b,precision)+'</td><td class="'+sign(delta)+'">'+diff+'</td></tr>';
    }).join('');
    return '<h3>'+heading+'均线</h3><div class="compareTable"><table><thead><tr><th>周期</th><th>'+data.at(-1)[0]+'</th><th>'+data.at(-2)[0]+'</th><th>差额</th></tr></thead><tbody>'+rows+'</tbody></table></div>';
  };
  $('guideTitle').textContent=r.name+' · 均线对比';
  $('guideText').innerHTML='<p class="comparison">'+['order','rise'].map(k=>'<span>'+modeNames[k]+' <b>'+esc(models[k].verdict[r.code])+'</b></span>').join('')+'</p>'+
    block(true)+block(false)+'<small>差额为本期均线减去上期同一条均线，单位为元。按前复权收盘价计算，先求差额再分别舍入显示。月线含当月，历史不足显示“—”。</small>';
  $('guide').showModal()
}
function favorite(c){
  const had=favorites.has(c);
  if(had)favorites.delete(c);else favorites.add(c);
  let saved=true;
  try{localStorage.setItem(key,JSON.stringify([...favorites]))}catch{saved=false}
  if(favoriteView){
    const wasOpen=detail.active(),period=detail.type();
    render(false);
    if(wasOpen&&selected)openStock(selected,period);
    else if(wasOpen)history.replaceState(null,'','#'+mode)
  }
  else{
    const btn=$('rows').querySelector('[data-star="'+c+'"]');if(btn)btn.outerHTML=star(c);
    $('favCount').textContent=model.list.filter(r=>favorites.has(r.code)).length||'';
    if(c===selected){
      $('fav').classList.toggle('starred',!had);$('fav').setAttribute('aria-pressed',!had);
      $('fav').title=had?'加入自选':'移出自选';$('fav').setAttribute('aria-label',$('fav').title)
    }
  }
  if(detail.active())detail.favorite(favorites.has(selected));
  toast(db.stocks[c][0]+(had?' 已移出自选':' 已加入自选')+(saved?'':'，仅本次有效'))
}
function closeDetail(){
  if(!detail.active())return;
  detail.close();
  document.title='A股选股台 · '+modeNames[mode];
  const el=$('rows').querySelector('[data-c="'+selected+'"]');
  el?.focus({preventScroll:true});
  if(selected)choose(selected,false,true)
}
function route(){
  if(!models)return;
  if(mode!==hashMode()){
    favoriteView=false;$('query').value='';setMode(hashMode())
  }
  const [,code,period]=location.hash.split('/');
  if(!code){closeDetail();return}
  const index=visible.findIndex(r=>r.code===code);
  if(index<0){
    closeDetail();
    history.replaceState(null,'','#'+mode);
    toast('当前股票池中没有这只股票');
    return
  }
  const type=Object.hasOwn(Series.names,period)?period:'time';
  if(selected!==code)choose(code,false,true);
  detail.open(visible[index],db,type,index,visible.length,favorites.has(code))
}
function openStock(code,period='time'){
  if(!code)return;
  const url='#'+mode+'/'+code+'/'+period;
  if(detail.active())history.replaceState(history.state,'',url);
  else history.pushState({fromPool:true},'',url);
  route()
}
function exitStock(){
  if(!detail.active())return;
  if(history.state?.fromPool)history.back();
  else{history.replaceState(null,'','#'+mode);closeDetail()}
}
function browse(step){
  const i=visible.findIndex(x=>x.code===selected);
  if(!visible[i+step])return;
  if(detail.active())openStock(visible[i+step].code,detail.type());
  else choose(visible[i+step].code,false,true)
}
function info(){
  if(!model)return;
  const s=model.stats,ys=db.years.slice(-4);
  $('guideTitle').textContent=modeNames[mode]+' · 筛选说明';
  $('guideText').innerHTML=
  '<h3>两份名单共用年报条件</h3><p>以 '+ys[0]+' 年为基准，'+ys.slice(1).join('、')+' 年的归母净利润都要高于上一年。亏损收窄也算增加，缺报、持平或下降均不通过。</p>'+
  (mode==='rise'?
    '<h3>逐条上升</h3><p>日线 MA20、MA60、MA120、MA250 各自高于上一交易日的同一条均线。月线 MA20、MA30、MA60、MA90 各自高于上个月的同一条均线。八条均须严格上升，不限制排列顺序。至少需要 251 根日线、91 根月线。</p>':
    '<h3>多头排列</h3><p>月线　MA20 ＞ MA30 ＞ MA60 ＞ MA90<br>日线　MA20 ＞ MA60 ＞ MA120 ＞ MA250</p><p>只看当期排列，不限制相对上期的升降。至少需要 250 根日线、90 根月线。</p>')+
  '<p>使用腾讯前复权有效 K 线收盘价的简单平均值，比较时不舍入。月线含截至所示交易日的当月。点“均线对比”可核实本期和上一期的数值。</p>'+
  '<h3>'+db.date+' 筛选结果</h3><p>在市 '+num(Object.keys(db.stocks).length,0)+' 只，'+s.annual+' 只缺少完整年报。'+model.pool.length+' 只利润连续增长，其中 '+s.short+' 只历史行情不足，'+s.missing+' 只行情待核，'+s.eligible+' 只可计算两组均线，最终入选 '+model.list.length+' 只。</p>'+
  (s.missing?'<small>待核代码　'+db.missing.join('、')+'</small>':'')+
  '<h3>数据与操作</h3><p>年报与在市名单截至 '+db.asOf+'。更新筛选会联网重算这批股票的日线和月线。自选保存在当前浏览器，只显示本次仍入选的股票。点表头排序，上下键切换股票。点击名称或代码查看多周期大图，点击其他行情列可在右侧预览。按 Esc 返回股票池。拖动中间分隔线可调整宽度，双击恢复。K 线可拖动、缩放。</p>'+
  '<small>归母净利润取自东方财富业绩报表，历史缺失年份留空。分时和前复权 K 线取自腾讯证券。白线为分时价，黄线为当日累计均价，量柱按手计。分钟量是末分钟成交量，5 分涨幅按最近五个交易分钟计算。表格和均线按筛选时点展示，盘中所选股票的分时会单独刷新，时间以图中标注为准。</small>';
  $('guide').showModal()
}
function download(){
  const titles=['交易日','股票代码','股票名称','行业','最新价(元)','涨跌幅(%)',...db.years.slice(-4).map(y=>y+'年归母净利润(元)'),
   ...Rule.periods.monthly.map(n=>'月MA'+n),...Rule.periods.daily.map(n=>'日MA'+n)];
  const rise=mode==='rise';
  if(rise)titles.push('上月交易日','上一交易日',...Rule.periods.monthly.map(n=>'上月MA'+n),...Rule.periods.daily.map(n=>'上日MA'+n));
  const lines=visible.map(r=>[db.date,'="'+r.code+'"',r.name,r.industry,r.price.toFixed(2),r.change??'',...r.profits.slice(-4).map(n=>(n/100).toFixed(2)),...[...r.month,...r.day].map(n=>n.toFixed(6)),
    ...(rise?[r.q.monthly.at(-2)[0],r.q.daily.at(-2)[0],...[...r.prevMonth,...r.prevDay].map(n=>n.toFixed(6))]:[])]);
  const data=[titles,...lines].map(row=>row.map((v,i)=>{
    const s=String(v);
    return '"'+((i===2||i===3)&&/^[=+@-]/.test(s)?"'":'')+s.replace(/"/g,'""')+'"'
  }).join(',')).join('\r\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\uFEFF',data],{type:'text/csv;charset=utf-8'}));
  a.download='三年递增_'+modeNames[mode]+'_'+db.date+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)
}
async function copyCodes(){
  const s=visible.map(r=>r.code).join('\n');
  try{await navigator.clipboard.writeText(s)}catch{
    const t=document.createElement('textarea');t.value=s;document.body.append(t);t.select();
    const ok=document.execCommand('copy');t.remove();if(!ok)return toast('请允许浏览器访问剪贴板或导出名单')
  }
  toast('已复制 '+visible.length+' 个代码')
}
function apply(next,result){
  db=next;models=result;
  for(const view of Object.values(models))view.list.forEach(attachQuote);
  $('marketDate').textContent=db.date;
  $('marketState').textContent=db.time>='15:00'?'已收盘':db.time+' 盘中';
  setMode(hashMode());route()
}
const summary=()=>Object.keys(modeNames).map(k=>modeNames[k]+' '+models[k].list.length+' 只').join('，');
// 仅在本浏览器缓存后续成功的重算。复用前校验在市名单、年报版本和交易日。
function persist(write,value){
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open('AshareProfitMA',1);
    open.onerror=()=>reject(open.error);open.onblocked=()=>reject(Error('缓存不可用'));
    open.onupgradeneeded=()=>open.result.createObjectStore('snapshots');
    open.onsuccess=()=>{
      const conn=open.result,tx=conn.transaction('snapshots',write?'readwrite':'readonly');
      const store=tx.objectStore('snapshots'),req=write?store.put(value,'latest'):store.get('latest');
      tx.oncomplete=()=>{conn.close();resolve(req.result)};
      tx.onabort=()=>{conn.close();reject(tx.error)}
    }
  })
}

let minuteController,minuteTimer;
function queueMinute(r){
  clearTimeout(minuteTimer);
  minuteController?.abort();
  const day=db.date;
  const poll=async()=>{
    if(!r||selected!==r.code||db.date!==day||request)return;
    const china=new Date(Date.now()+28800000).toISOString();
    const hhmm=china.slice(11,16);
    const sameSession=day===china.slice(0,10)&&db.time<'15:00'&&hhmm<='15:02';
    const active=sameSession&&((hhmm>='09:30'&&hhmm<='11:32')||(hhmm>='13:00'&&hhmm<='15:02'));
    if(sameSession&&!active){minuteTimer=setTimeout(poll,30000);return}
    if(!active&&r.tick)return;
    if(document.visibilityState==='visible'&&(!mobile.matches||detail.active())){
      const ac=minuteController=new AbortController();
      try{
        const t=(await fetchTicks([r.code],day,ac.signal))[r.code];
        if(!ac.signal.aborted&&selected===r.code&&db.date===day&&t&&
           t.points.length>=(r.tick?.points.length||0)&&(db.time<'15:00'||t.points.at(-1)[1]===r.price)){
          chart.minute(t);detail.minute(r.code,t);
          if(!r.tick){
            db.ticks[r.code]=t;
            for(const view of Object.values(models))for(const item of view.list)if(item.code===r.code)attachQuote(item);
            const el=$('rows').querySelector('[data-c="'+r.code+'"]');
            if(el)el.outerHTML=row(r,visible.indexOf(r));
          }
        }
      }catch{}
      if(ac.signal.aborted)return;
    }
    if(active)minuteTimer=setTimeout(poll,30000)
  };
  minuteTimer=setTimeout(poll,450)
}
async function update(){
  if(request){request.abort();return}
  if(!db)return;
  request=new AbortController();
  minuteController?.abort();clearTimeout(minuteTimer);
  $('update').classList.add('busy');$('update').querySelector('span').textContent='取消更新';
  $('progress').hidden=false;
  try{
    const progress=text=>$('progress').textContent=text;
    const fresh=await refreshQuotes(model.pool,db.date,request.signal,progress,db.time>='15:00'&&!model.stats.missing);
    const next=fresh.unchanged?{...db}:{...db,...fresh,hits:null,risingHits:null,ticks:{},periods:{}};
    const result=Rule.both(next);
    if(!fresh.unchanged)Rule.compact(next,result);
    const union=[...new Set([...next.hits,...next.risingHits])];
    const pending=union.filter(c=>!fresh.unchanged||!next.ticks?.[c]?.points?.length);
    if(pending.length){
      const fetched=await fetchTicks(pending,next.date,request.signal,progress);
      const ticks={...next.ticks};
      for(const [code,t] of Object.entries(fetched)){
        const d=next.quotes[code].daily.at(-1);
        if(next.time>='15:00'&&(t.points.length!==241||d[4]!==t.points.at(-1)[1]))continue;
        ticks[code]=t
      }
      next.ticks=ticks;
    }
    if(request.signal.aborted)throw new DOMException('已取消','AbortError');
    const missing=union.filter(c=>!next.ticks?.[c]?.points?.length).length;
    if(!fresh.unchanged&&missing&&missing===union.length)throw Error('分时行情暂不可用，保留原结果');
    apply(next,result);
    let note=missing?'，'+missing+' 只分时待核':'';
    if(!fresh.unchanged||pending.length){
      try{await persist(true,{date:db.date,time:db.time,asOf:db.asOf,years:db.years,quotes:db.quotes,hits:db.hits,risingHits:db.risingHits,missing:db.missing,ticks:db.ticks})}
      catch{note+='，仅本次有效'}
    }
    toast(db.date+(fresh.unchanged?' 收盘已复核，':' 已更新，')+summary()+note)
  }catch(e){toast(e.name==='AbortError'?'已取消，保留原结果':e.message||'更新失败，保留原结果')}
  finally{
    request=null;$('progress').hidden=true;$('update').classList.remove('busy');$('update').querySelector('span').textContent='更新筛选';
    const current=visible.find(row=>row.code===selected);if(current)queueMinute(current)
  }
}
$('favTab').onclick=()=>switchTab(!favoriteView);
for(const name of Object.keys(modeNames))$(name+'Mode').onclick=()=>{
  favoriteView=false;
  if(mode===name){render(false);return}
  location.hash=name;
};
window.addEventListener('hashchange',route);
$('compare').onclick=compare;
$('financeBtn').onclick=()=>{$('finance').showModal();chart.resize()};
$('closeFinance').onclick=()=>$('finance').close();
$('finance').onclick=e=>{if(e.target===$('finance'))$('finance').close()};
const divider=$('split');
function splitAt(percent,save=false){
  const width=Math.max(40,Math.min(80,percent||64));
  document.documentElement.style.setProperty('--split',width+'%');
  divider.setAttribute('aria-valuenow',Math.round(width));
  if(save)try{localStorage.setItem('ashare-split',String(width))}catch{}
}
try{splitAt(Number(localStorage.getItem('ashare-split')))}catch{}
divider.onpointerdown=e=>{
  divider.setPointerCapture(e.pointerId);
  document.body.classList.add('resizing');
};
divider.onpointermove=e=>{
  if(divider.hasPointerCapture(e.pointerId))splitAt(e.clientX/$('workspace').clientWidth*100);
};
divider.onlostpointercapture=()=>{
  document.body.classList.remove('resizing');
  splitAt(+divider.getAttribute('aria-valuenow'),true)
};
divider.ondblclick=()=>splitAt(64,true);
divider.onkeydown=e=>{
  if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
    e.stopPropagation();e.preventDefault();
    splitAt(+divider.getAttribute('aria-valuenow')+(e.key==='ArrowLeft'?-2:2),true)
  }
};

$('query').oninput=()=>render();
$('query').onkeydown=e=>{if(e.key==='Enter'&&visible.length){$('query').blur();choose(visible[0].code,true,true)}};
$('fav').onclick=()=>favorite(selected);
$('rows').onclick=e=>{
  const btn=e.target.closest('button'),tr=e.target.closest('tr');
  if(btn)favorite(btn.dataset.star);
  else if(tr){
    if(e.ctrlKey||e.shiftKey||e.metaKey)return;
    e.preventDefault();
    choose(tr.dataset.c,mobile.matches||e.target.closest('td').cellIndex<=2||e.detail>1);
  }
};
$('rows').onkeydown=e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches('tr')){e.preventDefault();choose(e.target.dataset.c,true)}};
for(const btn of document.querySelectorAll('th button'))btn.onclick=()=>{
  dir=sortKey===btn.dataset.sort?-dir:btn.dataset.sort==='code'?1:-1;sortKey=btn.dataset.sort;render()
};
$('prev').onclick=()=>browse(-1);$('next').onclick=()=>browse(1);
$('expand').onclick=$('name').onclick=()=>openStock(selected);
$('name').title='查看个股行情';
$('timeCanvas').ondblclick=()=>openStock(selected);
$('candles').ondblclick=()=>openStock(selected,chart.current()==='monthly'?'month':'day');
$('sFinance').onclick=$('financeBtn').onclick;
$('sCompare').onclick=compare;
$('sStar').onclick=()=>favorite(selected);
$('sNext').onclick=()=>browse(1);$('sPrev').onclick=()=>browse(-1);
$('toPool').onclick=exitStock;
$('about').onclick=$('detailRule').onclick=info;
$('shut').onclick=()=>$('guide').close();
$('guide').onclick=e=>{if(e.target===$('guide'))$('guide').close()};
$('update').onclick=update;$('csv').onclick=download;$('copy').onclick=copyCodes;
document.addEventListener('keydown',e=>{
  if($('guide').open||$('finance').open||e.target.matches('input,textarea')||e.ctrlKey||e.altKey||e.metaKey)return;
  if(e.key==='Escape')exitStock();
  else if(e.key==='Enter'&&selected&&!detail.active()&&e.target===document.body)openStock(selected);
  else if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){
    e.preventDefault();browse(['ArrowLeft','ArrowUp'].includes(e.key)?-1:1)
  }
});
async function boot(){
  const bytes=Uint8Array.from(atob($('snapshot').textContent),c=>c.charCodeAt(0));
  $('snapshot').remove();
  const base=JSON.parse(pako.ungzip(bytes,{to:'string'}));
  apply(base,Rule.both(base));
  try{
    const old=await persist(false);
    if(old&&old.ticks&&Array.isArray(old.risingHits)&&old.asOf===base.asOf&&old.years.join()===base.years.join()&&old.date+old.time>base.date+base.time){
      const restored={...base,...old,periods:{}};
      apply(restored,Rule.both(restored))
    }
  }catch{}
  $('update').disabled=false
}
boot().catch(err=>{$('empty').hidden=false;$('empty').textContent='数据暂时无法载入，请重新打开网页。'+err.message});
})();
