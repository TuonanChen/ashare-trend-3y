function plotTools($,num){
  const grid='#303030',grey='#a3a3aa';
  function setup(canvas) {
    const w=canvas.clientWidth,h=canvas.clientHeight,r=Math.min(devicePixelRatio||1,3);
    if(w<150||h<50)return;
    const ctx=canvas.getContext('2d');
    if(canvas.width!==Math.round(w*r)||canvas.height!==Math.round(h*r)){
      canvas.width=Math.round(w*r);canvas.height=Math.round(h*r)
    }
    ctx.setTransform(r,0,0,r,0,0);
    ctx.clearRect(0,0,w,h);
    ctx.lineJoin='round';
    ctx.font=(w<410?'12px':'13px')+' Arial,"Microsoft YaHei",sans-serif';
    ctx.textBaseline='middle';
    function line(x,y,a,b,color=grid,dashed=false) {
      ctx.setLineDash(dashed?[4,4]:[]);
      ctx.strokeStyle=color;ctx.lineWidth=1;ctx.beginPath();
      ctx.moveTo(Math.round(x)+.5,Math.round(y)+.5);ctx.lineTo(Math.round(a)+.5,Math.round(b)+.5);ctx.stroke();ctx.setLineDash([]);
    }
    function label(str,x,y,align='left',color=grey){
      ctx.fillStyle=color;ctx.textAlign=align;ctx.fillText(str,x,y)
    }
    return {ctx,w,h,line,label}
  }
  const clamp=(n,lo,hi)=>Math.max(lo,Math.min(n,hi));
  const price=v=>v==null?'—':v.toFixed(2);
  function showTip(id,text,x,y) {
    const el=$(id);
    el.innerHTML=text;el.hidden=false;
    const w=el.parentElement.clientWidth,h=el.parentElement.clientHeight;
    el.style.left=clamp(x+14+el.offsetWidth<w?x+14:x-14-el.offsetWidth,0,w-el.offsetWidth)+'px';
    el.style.top=clamp(y,0,h-el.offsetHeight)+'px';
  }
  function drawPath(ctx,values,X,Y,color,width=1){
    ctx.lineWidth=width;ctx.strokeStyle=color;ctx.beginPath();
    let running=false;
    values.forEach((v,i)=>{
      if(v==null){running=false;return}
      if(running)ctx.lineTo(X(i),Y(v));else ctx.moveTo(X(i),Y(v));
      running=true
    });
    ctx.stroke()
  }
  const volText=v=>v>=1e8?num(v/1e8)+'亿':v>=1e4?num(v/1e4)+'万':num(v,v%1?2:0);
  return {setup,clamp,price,showTip,drawPath,volText}
}
function charts($,num,pct,sign) {
  const cs=$('candles'),bars=$('profitChart');
  const red='#ff4249',green='#21ed68',cyan='#03eced',maColors=['#eeeeee','#ffed55','#ef63ff','#20df93'];
  const intraday=$('timeCanvas');
  let tick=null,hover=null;
  const grid='#303030',grey='#a3a3aa';
  let rec,years,mode='daily',data,periods,ma,amount,end,mouse=null,drag=null,annual=-1;
  let stride=7,left=54,barLeft=50,barStep=40;
  const {setup,clamp,price,showTip,drawPath,volText}=plotTools($,num);
  function period(next){
    if(!rec)return;
    mode=next;
    $('day').setAttribute('aria-pressed',mode==='daily');
    $('month').setAttribute('aria-pressed',mode==='monthly');
    data=rec.q[mode];periods=Rule.periods[mode];
    const sums=[0];
    for(const entry of data)sums.push(sums.at(-1)+Math.round(entry[4]*Rule.scale));
    ma=periods.map(n=>data.map((r,i)=>i+1<n?null:(sums[i+1]-sums[i+1-n])/(Rule.scale*n)));
    reset()
  }

  function paintMinute(){
    if(!rec)return;
    const cfg=setup(intraday);if(!cfg)return;
    const {ctx,w,h,line,label}=cfg;
    $('minuteTip').hidden=true;
    const pts=tick?.points||[],prev=tick?.prev;
    $('noMinute').hidden=!!(pts.length&&prev);
    if(!pts.length||!prev){
      $('tickAt').textContent=rec.q.daily.at(-1)[0];$('minutePrice').textContent='';$('average').textContent='';
      return
    }
    const last=pts.length-1,prices=pts.map(p=>p[1]),avgs=pts.map(p=>p[3]);
    const stepCount=h>295?4:h>215?3:2;
    const greatest=Math.max(...prices.map(v=>Math.abs(v-prev)),...avgs.map(v=>v==null?0:Math.abs(v-prev)));
    const half=Math.max(stepCount,Math.ceil(greatest*104/stepCount)*stepCount)/100;
    const leftPad=Math.max(43,ctx.measureText(price(prev+half)).width+12);
    const right=w-Math.max(49,ctx.measureText('-'+num(half/prev*100)+'%').width+11);
    const top=11,base=h-23,mid=Math.round(top+(base-top)*.68);
    const vTop=mid+10,volH=Math.max(10,base-vTop);
    const X=i=>leftPad+i/240*(right-leftPad),Y=v=>top+((prev+half)-v)/(2*half)*(mid-top);
    const maxVol=Math.max(...pts.map(p=>p[2]))||1;
    const vScale=h>260?3:2;
    const chartMax=Math.ceil(maxVol/vScale)*vScale;
    const labels=['09:30','10:30','11:30','14:00','15:00'];
    for(let i=0;i<=8;i++){
      const x=X(i*30);
      line(x,top,x,mid,grid,i%2!==0);line(x,vTop,x,base,grid,i%2!==0);
      if(i%2===0&&(w>300||i%4===0))label(labels[i/2],x,h-10,'center');
    }
    for(let i=-stepCount;i<=stepCount;i++){
      const px=prev+i*half/stepCount,y=Y(px),clr=i>0?red:i<0?green:'#dedede';
      line(leftPad,y,right,y,i===0?'#777':grid);
      label(price(px),leftPad-6,y,'right',clr);
      const delta=i*half/stepCount/prev*100;
      label(delta===0?'0.00%':delta.toFixed(2)+'%',right+5,y,'left',clr)
    }
    for(let j=0;j<=vScale;j++){
      const y=base-volH*j/vScale;
      line(leftPad,y,right,y);
      if(j!==0){
        const v=chartMax*j/vScale;
        label(v>=10000?(v/10000).toFixed(1)+'万':String(Math.round(v)),leftPad-6,y+(j===vScale?3:0),'right','#c8c8c8');
      }
    }
    label('量能',right+6,vTop+7,'left','#c8c8c8');label('手',right+6,vTop+24);
    const barWidth=clamp((right-leftPad)/241*.65,.8,4);
    for(let i=0;i<pts.length;i++){
      if(!pts[i][2])continue;
      const bh=Math.max(1,pts[i][2]/chartMax*volH);
      const prior=i?pts[i-1][1]:prev;
      ctx.fillStyle=prices[i]>prior?red:prices[i]<prior?green:'#aaaaaa';
      ctx.fillRect(X(i)-barWidth/2,base-bh,barWidth,bh);
    }
    drawPath(ctx,prices,X,Y,'#fafafa',1.18);
    drawPath(ctx,avgs,X,Y,'#fce52c',1.15);
    const idx=hover?clamp(Math.round((hover.x-leftPad)/(right-leftPad)*240),0,last):last;
    const [hm,px,v,avg]=pts[idx];
    $('tickAt').textContent=(w>=324?tick.date.slice(5).replace('-','/')+' ':'')+hm;
    $('minutePrice').textContent='现价 '+price(px);
    $('average').textContent='均价 '+price(avg);
    if(hover){
      const x=X(idx),y=clamp(hover.y,top,base);
      line(x,top,x,base,'#a5a5a5',true);line(leftPad,y,right,y,'#aaa',true);
      ctx.fillStyle='white';ctx.beginPath();ctx.arc(x,Y(px),2.6,0,Math.PI*2);ctx.fill();
      showTip('minuteTip','<strong>'+tick.date+'　'+hm+'</strong>价格 '+price(px)+'　'+pct((px/prev-1)*100)+'<br>均价 '+price(avg)+'<br>分钟量 '+volText(v)+' 手',x,top+3)
    }
  }
  function reset(){
    if(!rec)return;
    end=data.length;
    const count=Math.round((cs.clientWidth||480)/9.6);
    amount=Math.min(end,clamp(count,32,mode==='daily'?125:70));
    mouse=null;drag=null;paint()
  }
  function paint(){
    if(!rec)return;
    const cfg=setup(cs);if(!cfg)return;
    const {ctx,w,h,line,label}=cfg;
    const start=end-amount,ticks=data.slice(start,end);
    let hi=Math.max(...ticks.map(r=>r[2])),lo=Math.min(...ticks.map(r=>r[3]));
    const lines=ma.map(a=>a.slice(start,end));
    for(const series of lines){
      for(const v of series)if(v!==null){hi=Math.max(hi,v);lo=Math.min(lo,v)}
    }
    const pad=(hi-lo)*.085||1;hi+=pad;lo-=pad;
    const top=9,base=h-23,sep=Math.round(top+(base-top)*.695);
    const right=w-Math.max(53,Math.ceil(Math.max(ctx.measureText(price(hi)).width,ctx.measureText(price(lo)).width))+14);
    left=6;stride=(right-left)/amount;
    const X=i=>left+stride*(i+.5),Y=v=>top+(hi-v)/(hi-lo)*(sep-top);
    const nY=clamp(Math.floor((sep-top)/38),2,7);
    for(let i=0;i<=nY;i++){
      const v=hi-(hi-lo)*i/nY,y=Y(v);
      line(left,y,right,y,grid,i>0&&i<nY);label(price(v),right+6,y)
    }
    const nX=Math.max(1,Math.floor((right-left)/(mode==='daily'?111:91)));
    for(let i=0;i<=nX;i++){
      const idx=Math.round(i/nX*(amount-1)),x=X(idx);
      const str=ticks[idx][0].slice(0,mode==='daily'?10:7);
      if(i&&i<nX)line(x,top,x,base,grid,true);
      label(str,i===0?left:i===nX?right:x,h-10,i===0?'left':i===nX?'right':'center');
    }
    line(left,base,right,base);line(left,top,left,base);line(right,top,right,base);
    const maxVol=Math.max(...ticks.map(r=>r[5]))||1;
    const bodyWidth=clamp(stride*.7,1,25),vh=Math.max(5,base-sep-19);
    const V=v=>base-v/maxVol*vh;
    line(left,base-vh/2,right,base-vh/2,grid,true);
    label(maxVol>=1e4?(maxVol/1e4).toFixed(1)+'万':num(maxVol,0),right+4,sep+17);
    label('手',right+6,base-7);
    function candle(x,y,width,height,up){
      const color=up?red:cyan;
      if(up&&width>2.6&&height>2.1){
        ctx.strokeStyle=color;ctx.lineWidth=1;
        ctx.fillStyle='#080808';ctx.fillRect(x-width/2,y,width,height);
        ctx.strokeRect(Math.round(x-width/2)+.5,Math.round(y)+.5,Math.max(1,Math.round(width)-1),Math.max(1,Math.round(height)-1))
      }else{
        ctx.fillStyle=color;ctx.fillRect(x-width/2,y,width,height)
      }
    }
    let highest=0,lowest=0;
    for(const [i,[date,o,a,b,c,vol]] of ticks.entries()){
      const x=X(i),up=c>=o;
      if(a>ticks[highest][2])highest=i;
      if(b<ticks[lowest][3])lowest=i;
      line(x,Y(a),x,Y(b),up?red:cyan);
      candle(x,Math.min(Y(o),Y(c)),bodyWidth,Math.max(1.2,Math.abs(Y(o)-Y(c))),up);
      const height=Math.max(1,vol/maxVol*vh);
      candle(x,base-height,bodyWidth,height,up)
    }
    lines.forEach((series,j)=>drawPath(ctx,series,X,Y,maColors[j],1.08));
    const pos=mouse?clamp(Math.floor((mouse.x-left)/stride),0,amount-1):amount-1;
    const [day,o,a,b,c,v]=ticks[pos];
    const legend=periods.map((n,j)=>'<span style="color:'+maColors[j]+'">MA'+n+' '+price(lines[j][pos])+'</span>').join('');
    if($('legend').innerHTML!==legend)$('legend').innerHTML=legend;
    const vol=volText(v)+'手';
    label('成交量 '+vol,left+2,sep+10,'left','#ddd');
    for(const [i,n] of [5,10].entries()){
      const avg=ticks.map((_,j)=>start+j<n-1?null:data.slice(start+j-n+1,start+j+1).reduce((s,q)=>s+q[5],0)/n);
      ctx.save();ctx.beginPath();ctx.rect(left,sep+17,right-left,base-sep-17);ctx.clip();
      drawPath(ctx,avg,X,V,maColors[i],1);
      ctx.restore();
      if(right>208+i*99&&avg[pos]!=null)label('MA'+n+' '+volText(avg[pos]),left+118+i*99,sep+10,'left',maColors[i]);
    }
    if(!mouse&&sep-top>88){
      for(const [i,key,dir] of [[highest,2,-1],[lowest,3,1]]){
        const px=ticks[i][key],x=X(i),y=Y(px),side=x>(left+right)/2?-1:1;
        const ty=clamp(y+dir*11,top+5,sep-6);
        line(x,y,x+side*7,ty,'#ccc');line(x+side*7,ty,x+side*17,ty,'#ccc');
        label(price(px),x+side*20,ty,side>0?'left':'right','#eee')
      }
    }
    if(mouse){
      const x=X(pos),y=clamp(mouse.y,top,base);
      line(x,top,x,base,'#aaa',true);line(left,y,right,y,'#aaa',true);
      ctx.fillStyle='#f0f3f8';ctx.beginPath();ctx.arc(x,Y(c),2.7,0,Math.PI*2);ctx.fill();
      showTip('priceTip','<strong>'+day+'</strong>开 '+price(o)+'　高 '+price(a)+'<br>低 '+price(b)+'　收 '+price(c)+'<br>成交量 '+vol,x,13)
    }else $('priceTip').hidden=true;
    $('more').disabled=amount<=16;
    $('less').disabled=amount>=data.length;
  }
  function profit(){
    if(!rec)return;
    const cfg=setup(bars);if(!cfg)return;
    const {ctx,w,h,line,label}=cfg;
    const amounts=rec.profits.map(n=>n==null?null:n/1e6);
    const start=Math.max(0,amounts.findIndex(v=>v!=null));
    const a=amounts.slice(start),n=a.length;
    const top=11,base=h-25,right=w-10;
    const min=Math.min(0,...a),max=Math.max(0,...a);
    const raw=(max-min)/(h>185?5:3)||1,pow=10**Math.floor(Math.log10(raw));
    const step=[1,1.25,1.5,2,2.5,3,4,5,6,8,10].find(f=>f*pow>=raw)*pow;
    const lower=Math.floor(min/step)*step,upper=Math.ceil(max/step)*step;
    const Y=v=>top+(upper-v)/(upper-lower||1)*(base-top);
    const digits=step<1?2:step%1?1:0;
    barLeft=Math.ceil(Math.max(ctx.measureText(num(lower,digits)).width,ctx.measureText(num(upper,digits)).width))+18;
    barStep=(right-barLeft)/n;
    for(let j=0;j<=Math.round((upper-lower)/step);j++){
      const v=lower+j*step,y=Y(v);
      line(barLeft,y,right,y,Math.abs(v)<1e-7?'#545963':'#333944',Math.abs(v)>1e-7);
      label(num(v,digits),barLeft-8,y,'right')
    }
    const idx=annual<0?n-1:clamp(annual,0,n-1);
    const X=i=>barLeft+(i+.5)*barStep, bw=Math.min(46,barStep*.5);
    for(let i=0;i<n;i++){
      const v=a[i],x=X(i);
      if(i===idx&&annual>=0){
        ctx.fillStyle='#ffffff0a';ctx.fillRect(x-barStep/2,top,barStep,base-top)
      }
      if(v!=null){
        const y=Y(v),height=Math.max(1,Math.abs(y-Y(0)));
        ctx.fillStyle=v<0?'#29bd95':i>=n-3?'#fb555a':'#ae363e';
        if(i===idx&&annual>=0)ctx.fillStyle=v<0?'#69e7c2':'#ff8686';
        ctx.fillRect(x-bw/2,Math.min(y,Y(0)),bw,height);
      }
      const year=String(years[start+i]);
      if(barStep>=18||i===n-1||(n-1-i)%2===0)label(barStep>=33?year:"’"+year.slice(-2),x,h-10,'center',i>=n-3?'#e1e4eb':grey)
    }
    const cur=a[idx],prev=a[idx-1],g=cur==null||!prev?null:(cur-prev)/Math.abs(prev)*100;
    $('lastYear').textContent=years[start+idx]+' 年报';
    $('lastAmount').textContent=cur==null?'未披露':Math.abs(cur)>=10000?num(cur/1e4,2)+' 亿':num(cur,2)+' 万';
    $('lastGrowth').textContent=g==null?'':pct(g);
    $('lastGrowth').className=sign(g);
    if(annual>=0){
      showTip('barTip','<strong>'+years[start+idx]+'-12-31</strong>'+(cur==null?'暂无数据':num(cur,2)+' 万元')+(g==null?'':'<br>同比 '+pct(g)),X(idx),2)
    }else $('barTip').hidden=true;
  }
  function zoom(diff){
    if(!data)return;
    const next=clamp(Math.round(amount*diff),16,data.length);
    end=clamp(end,next,data.length);amount=next;mouse=null;paint()
  }
  function point(e,el){
    const rect=el.getBoundingClientRect();
    return {x:(e.clientX-rect.left)*el.clientWidth/rect.width,y:(e.clientY-rect.top)*el.clientHeight/rect.height}
  }
  $('day').onclick=()=>period('daily');$('month').onclick=()=>period('monthly');
  $('more').onclick=()=>zoom(.75);$('less').onclick=()=>zoom(1.34);$('reset').onclick=reset;
  cs.onwheel=e=>{if(e.ctrlKey||!rec)return;e.preventDefault();zoom(e.deltaY<0?.85:1.18)};
  cs.onpointerdown=e=>{
    cs.setPointerCapture(e.pointerId);mouse=point(e,cs);drag={x:mouse.x,at:end};paint()
  };
  cs.onpointermove=e=>{
    if(!rec)return;
    mouse=point(e,cs);
    if(drag && Math.abs(mouse.x-drag.x)>5){
      end=clamp(drag.at-Math.round((mouse.x-drag.x)/stride),amount,data.length);
      mouse=null;
    }
    paint()
  };
  cs.onpointerup=()=>{drag=null};
  cs.onpointerleave=cs.onpointercancel=cs.onblur=()=>{drag=mouse=null;paint()};
  bars.onpointermove=bars.onpointerdown=e=>{
    if(!rec)return;
    const n=years.length-rec.profits.findIndex(v=>v!=null);
    annual=clamp(Math.floor((point(e,bars).x-barLeft)/barStep),0,n-1);profit()
  };
  bars.onpointerleave=bars.onblur=()=>{annual=-1;profit()};
  bars.onkeydown=e=>{
    if(!rec||!['ArrowLeft','ArrowRight'].includes(e.key))return;
    e.stopPropagation();e.preventDefault();
    const n=years.length-rec.profits.findIndex(v=>v!=null);
    annual=clamp((annual<0?n-1:annual)+(e.key==='ArrowRight'?1:-1),0,n-1);profit()
  };

  intraday.onpointerdown=intraday.onpointermove=e=>{hover=point(e,intraday);paintMinute()};
  intraday.onpointerleave=intraday.onpointercancel=intraday.onblur=()=>{hover=null;paintMinute()};
  function resize(){paintMinute();paint();profit()}
  const observer=new ResizeObserver(()=>requestAnimationFrame(resize));
  for(const canvas of [cs,intraday,bars])observer.observe(canvas);
  return {show(r,ys){
    rec=r;years=ys;annual=-1;hover=null;tick=rec?.tick;
    if(rec){period(mode);paintMinute();profit()}
  },minute(t){tick=t;paintMinute()},current:()=>mode,resize}
}
