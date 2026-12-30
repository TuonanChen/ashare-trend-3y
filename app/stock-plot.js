function stockPlot($,num,pct,sign){
  const canvas=$('sPlot'),{setup,price,clamp,drawPath,volText,showTip}=plotTools($,num);
  const red='#ff484f',cyan='#04e7ec',green='#27e16c',white='#efefef',yellow='#f9e131';
  const colors=[white,yellow,'#fc5df8','#18e6a2'];
  let type,rows=[],modeLine,minutes,ma,windows,volMA,indicator,total,amount,end,anchor,cursor;
  let left,right,stride,pointX,showMA=true,showMACD=true;
  const setPressed=(id,val)=>$(id).setAttribute('aria-pressed',String(val));
  const color=(x,neg=green)=>x>0?red:x<0?neg:white;
  const span=(name,v,c)=>'<span>'+name+' <b style="color:'+c+'">'+v+'</b></span>';
  function show(next,bars,lineData){
    type=next;minutes=lineData;modeLine=type==='time'||type==='five';
    rows=modeLine?minutes?.points||[]:bars||[];
    total=rows.length;
    indicator=Series.macd(rows);
    windows=type==='day'?Rule.periods.daily:type==='month'?Rule.periods.monthly:[5,10,20,60];
    ma=modeLine?[]:windows.map(n=>Series.average(rows,n));
    volMA=modeLine?[]:[5,10].map(n=>Series.average(rows,n,5));
    $('sMA').textContent=modeLine?'均价线':'均线';
    for(const id of ['sZoomOut','sZoomIn','sReset'])$(id).hidden=modeLine;
    $('sPlot').setAttribute('aria-label',Series.names[type]+(modeLine?'走势图':'K线图')+'、成交量及指标，左右键查询数据');
    reset()
  }
  function reset(){
    end=total;cursor=anchor=null;
    const count=Math.floor((canvas.clientWidth-64)/9.3);
    amount=modeLine?total:Math.min(total,clamp(count,31,type==='month'?95:178));
    paint()
  }
  function zoom(factor){
    if(modeLine||total<2)return;
    const next=clamp(Math.round(amount*factor),Math.min(10,total),total);
    if(cursor){
      const frac=clamp((cursor.x-left)/(right-left),0,1);
      end=Math.round(end+(1-frac)*(next-amount))
    }
    end=clamp(end,next,total);amount=next;cursor=null;paint()
  }
  function paint(){
    if(!type||$('stockPage').hidden)return;
    const cfg=setup(canvas);if(!cfg)return;
    const {w,h,ctx,line,label}=cfg;
    $('sTip').hidden=true;
    if(!total){$('stockLegend').textContent='';return}
    const narrow=w<540,small=w<370;
    const font=(small||h<255?12:narrow?13:w>1380?16:14);
    ctx.font=font+'px Arial,"Microsoft YaHei",sans-serif';
    const start=end-amount,a=rows.slice(start,end),last=amount-1;
    const top=11,base=h-24,space=base-top;
    const macH=showMACD?Math.max(41,Math.round(space*.205)):0;
    const sep=base-macH,volH=Math.max(43,Math.round(space*(showMACD ? .202 : .245))),mid=sep-volH;
    const vh=mid+23,mh=sep+23,vBase=sep-4;
    const nY=clamp(Math.round((mid-top)/86),(mid-top)<89?1:2,8);
    if(!modeLine){
      const label=Series.names[type]+' · '+(/^m\d/.test(type)?'不复权':'前复权');
      $('sBasis').textContent=label+'　'+a[0][0].slice(0,10)+' 至 '+a.at(-1)[0].slice(0,10)
    }
    const anchorPrice=modeLine?minutes.days[0].prev:null;
    const lineMA=showMA?ma.map(m=>m.slice(start,end)):[];
    let high=Math.max(...a.map(v=>v[2])),low=Math.min(...a.map(v=>v[3]));
    const iHigh=a.findIndex(v=>v[2]===high),iLow=a.findIndex(v=>v[3]===low);
    const include=values=>{for(const px of values)if(px!=null){high=Math.max(high,px);low=Math.min(low,px)}};
    if(modeLine){
      if(showMA)include(a.map(v=>v[6]));
      const range=Math.max(nY,Math.ceil(Math.max(high-anchorPrice,anchorPrice-low)*103/nY)*nY)/100;
      high=anchorPrice+range;low=anchorPrice-range
    }else{
      lineMA.forEach(include);
      const margin=(high-low)*.072||.1;
      high+=margin;low-=margin
    }
    left=Math.max(narrow?40:61,Math.ceil(ctx.measureText(price(high)).width)+11);
    const rightText=modeLine?'-'+Math.abs((high/anchorPrice-1)*100).toFixed(2)+'%':'';
    right=w-(modeLine?Math.max(narrow?45:65,Math.ceil(ctx.measureText(rightText).width)+10):narrow?8:21);
    const width=right-left;
    $('sHint').textContent=modeLine?(type==='five'?'右轴以首日昨收为基准　':'')+'白线 价格　'+(showMA?'黄线 均价　':'')+'成交量（手）':'滚轮缩放　拖动平移　成交量（手）';
    stride=width/(modeLine?minutes.days.length*241-1:amount);
    const X=pointX=i=>left+stride*(modeLine?minutes.slots[i]:i+.5);
    const Y=v=>top+(high-v)/(high-low)*(mid-top);
    const pos=cursor?clamp(Math.round((cursor.x-left)/stride-(modeLine?0:.5)),0,last):last;
    const [stamp,o,hi,lo,close,volume,avg,prior]=a[pos];
    const prev=modeLine?prior:rows[start+pos-1]?.[4];
    const change=prev?(close/prev-1)*100:null;
    const marginLine='#494949';
    const setLegend=html=>{if($('stockLegend').innerHTML!==html)$('stockLegend').innerHTML=html};
    const datePart=type.startsWith('m')&&type!=='month'?stamp.slice(5):stamp;
    let legend='<strong>'+datePart+'</strong>';
    if(modeLine){
      legend+=span('最新',price(close),white)+(showMA?span('均价',price(avg),yellow):'')+span('涨幅',pct(change),color(change));
      if(!narrow)legend+=span('涨跌',(close>prev?'+':'')+price(close-prev),color(change))+span('分钟量',volText(volume)+'手',white)
    }else{
      if(w>990||!showMA){
        for(const [name,v] of [['开',o],['高',hi],['低',lo],['收',close]])legend+=span(name,price(v),color(prev?v-prev:0))
      }
      legend+=span('涨幅',pct(change),color(change));
      if(showMA)legend+=windows.map((n,j)=>'<span style="color:'+colors[j]+'">MA'+n+' '+price(lineMA[j][pos])+'</span>').join('')
    }
    setLegend(legend);
    const gridX=(x,dash=false)=>{
      line(x,top,x,mid,undefined,dash);line(x,vh,x,vBase,undefined,dash);
      if(showMACD)line(x,mh,x,base,undefined,dash)
    };
    if(type==='time'){
      const times=['09:30','10:00','10:30','11:00','11:30','13:30','14:00','14:30','15:00'];
      for(let j=0;j<=8;j++){
        const x=left+width*j/8;
        gridX(x,j%2===1);
        if(j%(width<260?4:width<580?2:1)===0)label(times[j],x,h-10,'center')
      }
    }else if(type==='five'){
      minutes.days.forEach((day,i)=>{
        const x=left+width*i/5;
        gridX(x);
        if(width>=380)gridX(x+width/10,true);
        const date=day.date.slice(5).replace('-','/');
        label(width<198?date.slice(-2)+'日':date,x+width/10,h-10,'center')
      });
      gridX(right)
    }else{
      const nX=Math.min(last,Math.max(1,Math.floor(width/(type[0]==='m'&&type!=='month'?132:102))));
      for(let i=0;i<=nX;i++){
        const ix=Math.round(last*i/(nX||1)),x=X(ix);
        if(i&&i<nX)gridX(x,true);
        const d=a[ix][0],txt=d.length>10?(width<235?d.slice(-5):d.slice(5)):type==='month'||type==='quarter'?d.slice(0,7):type==='year'?d.slice(0,4):d;
        label(txt,i===0?left:i===nX?right:x,h-10,i===0?'left':i===nX?'right':'center')
      }
      gridX(left);gridX(right)
    }
    for(let i=-nY;i<=nY;i++){
      const v=(high+low)/2+(high-low)*i/(2*nY),y=Y(v),col=modeLine?color(i):'#babac0';
      line(left,y,right,y,modeLine&&!i?'#646464':'#2d2d2d',!modeLine&&Math.abs(i)!==nY);
      label(price(v),left-6,y,'right',col);
      if(modeLine)label((i===0?0:(v/anchorPrice-1)*100).toFixed(2)+'%',right+4,y,'left',col)
    }
    const volLines=volMA.map(v=>v.slice(start,end));
    const maxVol=Math.max(...a.map(v=>v[5]),...volLines.flat().map(n=>n||0),1);
    const V=v=>vBase-v/maxVol*Math.max(1,vBase-vh-2);
    function cap(v){
      return v>=1e8?(v/1e8).toFixed(1)+'亿':v>=1e4?(v/1e4).toFixed(1)+'万':String(Math.round(v))
    }
    const nyv=clamp(Math.floor((vBase-vh)/34),1,4);
    for(let j=0;j<=nyv;j++){
      const v=maxVol*j/nyv;
      line(left,V(v),right,V(v));
      if(j)label(cap(v),left-6,V(v)+2,'right','#cbcbce')
    }
    const barW=modeLine?clamp(stride*.54,.76,3):clamp(stride*.7,1,34);
    const candle=(x,y,bottom,up)=>{
      const height=Math.max(1,bottom-y);
      const col=up?red:cyan;
      if(up&&barW>2.9&&height>2.1){
        const x0=Math.round(x-barW/2)+.5,y0=Math.round(y)+.5;
        ctx.fillStyle='#070707';ctx.fillRect(x0,y0,Math.round(barW)-1,Math.round(height)-1);
        ctx.strokeStyle=col;ctx.lineWidth=1;ctx.strokeRect(x0,y0,Math.round(barW)-1,Math.round(height)-1)
      }else{
        ctx.fillStyle=col;ctx.fillRect(x-barW/2,y,barW,height)
      }
    };
    a.forEach((item,i)=>{
      const [,open,high,low,c,v]=item,x=X(i),up=c>=open;
      if(modeLine){
        const p=minutes.slots[i]%241?a[i-1][4]:item[7];
        ctx.fillStyle=color(c-p);
        if(v)ctx.fillRect(x-barW/2,V(v),barW,Math.max(1,vBase-V(v)))
      }else{
        line(x,Y(high),x,Y(low),up?red:cyan);
        candle(x,Y(Math.max(open,c)),Y(Math.min(open,c)),up);
        if(v)candle(x,V(v),vBase,up)
      }
    });
    if(modeLine){
      minutes.days.forEach((day,i)=>{
        const x=j=>X(i*241+j);
        drawPath(ctx,day.points.map(p=>p[1]),x,Y,white,1.08);
        if(day.points.length===1){ctx.fillStyle=white;ctx.fillRect(x(0)-1,Y(day.points[0][1])-1,3,3)}
        if(showMA)drawPath(ctx,day.points.map(p=>p[3]),x,Y,yellow,1.12)
      })
    }else{
      lineMA.forEach((v,i)=>drawPath(ctx,v,X,Y,colors[i],1.22));
      volLines.forEach((v,i)=>drawPath(ctx,v,X,V,colors[i],1.04));
      if(!cursor)for(const [i,k,dy] of [[iHigh,2,-1],[iLow,3,1]]){
        const x=X(i),y=Y(a[i][k]),sx=x>(left+right)/2?-1:1,ty=clamp(y+dy*13,top+7,mid-6);
        line(x,y,x+sx*7,ty,'#ccc');line(x+sx*7,ty,x+sx*15,ty,'#ccc');
        label(price(a[i][k]),x+sx*18,ty,sx===1?'left':'right',white)
      }
    }
    function caption(items,y){
      let x=left;
      for(const [txt,c] of items){
        const len=ctx.measureText(txt).width;
        if(x+len>w-3)break;
        label(txt,x,y,'left',c);x+=len+(narrow?9:16)
      }
    }
    caption([[modeLine?'分钟量':'成交量','#b3b3b6'],[volText(volume)+'手',white],...volLines.map((a,i)=>['MA'+(i+1)*5+' '+(a[pos]==null?'—':volText(a[pos])),colors[i]])],mid+12);
    if(showMACD){
      const {dif,signal,hist}=indicator;
      const d=dif.slice(start,end),s=signal.slice(start,end),m=hist.slice(start,end);
      const max=Math.max(...d.map(Math.abs),...s.map(Math.abs),...m.map(Math.abs),.001)*1.03;
      const M=v=>(mh+base)/2-v/max*(base-mh)/2;
      line(left,mh,right,mh);line(left,base,right,base);
      line(left,M(0),right,M(0),marginLine);
      if(base-mh>=40)for(const v of [-max,max]){
        label(v.toFixed(max<.1&&left>=50?3:2),left-5,M(v),'right',color(v,cyan))
      }
      label('0',left-6,M(0),'right');
      m.forEach((v,i)=>line(X(i),M(0),X(i),M(v),v>=0?red:cyan));
      drawPath(ctx,d,X,M,white);drawPath(ctx,s,X,M,yellow);
      const c=v=>v.toFixed(3);
      caption([[narrow?'MACD':'MACD (12,26,9)','#bbb'],['DIF '+c(d[pos]),white],['DEA '+c(s[pos]),yellow],[(narrow?'柱 ':'MACD ')+c(m[pos]),color(m[pos],cyan)]],sep+10)
    }
    if(cursor){
      const x=X(pos),y=clamp(cursor.y??Y(close),top,base);
      line(x,top,x,base,'#b3b3b3',true);line(left,y,right,y,'#b3b3b3',true);
      ctx.fillStyle=white;ctx.beginPath();ctx.arc(x,Y(close),2.6,0,Math.PI*2);ctx.fill();
      if(y<=mid){
        ctx.fillStyle='#6d502e';ctx.fillRect(0,y-9,left,18);
        label(price(low+(mid-y)*(high-low)/(mid-top)),left-5,y,'right',white)
      }
      const text=modeLine?'价格 '+price(close)+'<br>均价 '+price(avg):'开 '+price(o)+'　高 '+price(hi)+'<br>低 '+price(lo)+'　收 '+price(close);
      showTip('sTip','<strong>'+stamp+'</strong>'+text+'<br>涨幅 <span class="'+sign(change)+'">'+pct(change)+'</span><br>成交量 '+volText(volume)+' 手',x,top+2)
    }
    $('sZoomOut').disabled=amount>=total;
    $('sZoomIn').disabled=amount<=10
  }
  function move(e){
    if(!total)return;
    const rect=canvas.getBoundingClientRect();
    cursor={x:(e.clientX-rect.left)*canvas.clientWidth/rect.width,y:(e.clientY-rect.top)*canvas.clientHeight/rect.height};
    if(anchor&&!modeLine&&Math.abs(cursor.x-anchor.x)>5){
      end=clamp(anchor.end-Math.round((cursor.x-anchor.x)/stride),amount,total);cursor=null
    }
    paint()
  }
  canvas.onpointermove=move;
  canvas.onpointerdown=e=>{
    canvas.setPointerCapture(e.pointerId);move(e);
    if(cursor)anchor={x:cursor.x,end}
  };
  canvas.onpointerup=()=>{anchor=null};
  canvas.onpointerleave=e=>{if(e.pointerType==='mouse'){anchor=cursor=null;paint()}};
  canvas.onpointercancel=canvas.onblur=()=>{anchor=cursor=null;paint()};
  canvas.onwheel=e=>{if(!modeLine&&!e.ctrlKey){e.preventDefault();zoom(e.deltaY<0?.85:1.18)}};
  canvas.onkeydown=e=>{
    if(!['ArrowLeft','ArrowRight'].includes(e.key)||!total||!pointX)return;
    e.preventDefault();e.stopPropagation();
    const i=cursor?Math.round((cursor.x-left)/stride-(modeLine?0:.5)):amount-1;
    const next=i+(e.key==='ArrowLeft'?-1:1);
    if(next<0&&end>amount)end--;
    if(next>=amount&&end<total)end++;
    cursor={x:pointX(clamp(next,0,amount-1))};paint()
  };
  $('sZoomOut').onclick=()=>zoom(1.33);$('sZoomIn').onclick=()=>zoom(.75);
  $('sReset').onclick=reset;
  $('sMA').onclick=()=>{showMA=!showMA;setPressed('sMA',showMA);paint()};
  $('sMACD').onclick=()=>{showMACD=!showMACD;setPressed('sMACD',showMACD);paint()};
  const observer=new ResizeObserver(()=>requestAnimationFrame(paint));observer.observe(canvas);
  return {show,paint}
}
