'use strict';
const el = id => document.getElementById(id);
const symbols = [...document.querySelectorAll('.mast a')].map(a => a.textContent);
const digits = s => s === 'XRP' ? 4 : 2;
const fmt = (s,v) => v.toLocaleString('en-US',{minimumFractionDigits:digits(s),maximumFractionDigits:digits(s)});
const plans = {A:'反弹做空',B:'破位做空',C:'突破做多'};
const snapshots = new Map();
let pin = null, mode = 'structure', previous, visible = [], fetching = false;

function evaluate(s,d,p,now) {
  const checks = p.confirmation?.checks;
  const math = TradeRisk.size(p,{equity:10000});
  const px = d.price.last;
  const long = p.side === 'long';
  const sign = long ? 1 : -1;
  if (!math.valid || checks?.length !== 5 || !(p.validUntil > now) || sign*(px-p.stop)<=0) return;
  const entry = (p.entryHigh+p.entryLow)/2;
  const [trend,,,structure,zone] = checks.map(c=>Number(c.ok));
  const missed = p.id === 'A' ? px > p.entryHigh || (p.tested && px <= p.targets[0])
    : sign*(px-entry) > entry*.003 || sign*(px-p.targets[0]) >= 0;
  const structural = p.targetBasis === 'structure';
  const points = [30*trend,25*structure,Math.floor(Math.max(0,Math.min(30,math.netRR*15))),structural?15:0];
  const count = checks.filter(c=>c.ok).length;
  const ready = !missed && count===5 && p.confirmation.met && math.meetsRR && structural;
  const state = missed ? '已错过' : !zone ? '等待到位' : count<5 ? '到位待确认' : '条件齐备';
  return {s,d,p,entry,points,score:points.reduce((a,b)=>a+b),count,zone,state,ready,
    group:ready?0:missed?2:1,rr:math.netRR};
}
// 只统计首页实际看到的合格信号。冻结点位，用下一个整点起的完整小时线复盘。
const hour=3600000;
function sampleStats(row,now) {
  const {s,p,d,ready}=row;
  const key='deskForwardV1:'+s+':'+p.id;
  try {
    const saved=localStorage.getItem(key);
    const stats=JSON.parse(saved||'null')||{wins:0,total:0,last:0};
    const trade=stats.open;
    if(trade) {
      const candles=d.ohlc1h.filter(b=>b.confirmed && b.t>=trade.start && b.t+hour<=now);
      for(let i=0;i<candles.length && i<24;i++){
        const b=candles[i];
        if(b.t!==trade.start+i*hour) { delete stats.open; break; }
        const entry=candles[0].o;
        const dir=trade.dir;
        if(dir*(entry-trade.stop)<=0 || dir*(trade.target-entry)<=0) {delete stats.open;break;}
        const stopped=dir>0?b.l<=trade.stop:b.h>=trade.stop;
        const reached=dir>0?b.h>=trade.target:b.l<=trade.target;
        if(!stopped && !reached && i<23) continue;
        const exit=stopped?(dir*(b.o-trade.stop)<0?b.o:trade.stop):reached?trade.target:b.c;
        const rate=(TradeRisk.DEFAULTS.feePct+TradeRisk.DEFAULTS.slippagePct)/100;
        stats.total++;
        if(dir*(exit-entry)>(entry+exit)*rate) stats.wins++;
        delete stats.open;
        break;
      }
    }
    if(ready && !stats.open && now-stats.last>=24*hour){
      stats.last=now;
      stats.open={start:(Math.floor(now/hour)+1)*hour,dir:p.side==='long'?1:-1,stop:p.stop,target:p.targets[0]};
    }
    const encoded=JSON.stringify(stats);
    if(encoded!==saved && stats.last) localStorage.setItem(key,encoded);
    return {rate:stats.total?(100*stats.wins/stats.total).toFixed(1)+'%':'暂无',
      sample:stats.wins+' 胜 / '+stats.total+' 例'+(stats.open?' · 1 待结算':'')};
  } catch {return {rate:'不可用',sample:'本地记录不可用'};}
}

function compare(a,b) {
  return a.group-b.group || b.score-a.score || b.rr-a.rr || a.s.localeCompare(b.s);
}
function best(s,now) {
  const d = snapshots.get(s);
  const age = now-d?.source?.quoteAt;
  if (!d?.review?.quality?.ready || !(age>=-5000 && age<=30000) || !d.ohlc1h?.length) return;
  const candidates=d.plans.map(p=>evaluate(s,d,p,now)).filter(Boolean);
  for (const row of candidates) row.history=sampleStats(row,now);
  return candidates.sort(compare)[0];
}
function spark(values) {
  const low = Math.min(...values);
  const span = Math.max(...values)-low || 1;
  const line = values.map((v,i)=>[i*100/(values.length-1||1),29-26*(v-low)/span].join(',')).join(' ');
  return `<svg aria-hidden="true" viewBox="0 0 100 32"><polyline points="${line}" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`;
}
function ticker(s) {
  const d = snapshots.get(s);
  const valid = d && Date.now()-d.source.quoteAt <= 30000;
  const pct = d?.price.changePct;
  const tone = pct>=0?'positive':'negative';
  return `<a class="ticker" href="/?symbol=${s}"><strong>${s}</strong> <small>/ USDT</small>
    <div>${valid?fmt(s,d.price.last):'—'}</div>
    ${valid?`<span class="${tone}">${pct>=0?'+':''}${pct?.toFixed(2)??'—'}% ${spark(d.sparkline)}</span>
    <small>${d.review.quality.ready?d.review.regime.label:'结构待更新'}</small>`:'<small>行情待更新</small>'}</a>`;
}
function renderChart(row) {
  const {p,s,d,entry,rr}=row;
  const changed = deskMarket.symbol !== s;
  if (changed) {
    const precision = digits(s);
    Object.assign(deskMarket,{symbol:s,instrument:s+'-USDT',digits:precision,priceFormat:{type:'price',precision,minMove:1/10**precision}});
    MarketChart.switchInstrument();
  }
  el('chartName').textContent=s+' / USDT';
  MarketChart.outlook({mode,selected:{...p,entry,netRR:rr},floor:d.nearest.sup?.price,ceiling:d.nearest.res?.price});
  MarketChart.render(d);
  MarketChart.quote(d);
  if(changed) MarketChart.showOutlook();
  document.querySelectorAll('[data-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===mode)));
}
function show(row) {
  const {s,p,d,state,count,points,score,rr}=row;
  const price = v=>fmt(s,v);
  const range = price(p.entryLow)+(p.entryLow===p.entryHigh?'':' – '+price(p.entryHigh));
  const condition = {A:'反弹至入场区后，观察 1H 动能转弱及连续两根 15 分钟收盘确认。',
    B:'观察 4 小时收盘是否跌破 '+range+'，再看短周期能否延续。',C:'观察 4 小时能否收在 '+range+' 上方，成交量需高于前四根均量。'}[p.id];
  const pending = p.confirmation.checks.filter(c=>!c.ok);
  const reasons = [
    points[0]?'周期同向':'1H、4H 未同时支持该方向',
    points[1]?'结构已确认':p.confirmation.checks[3].text+' 未满足',
    '首目标净盈亏比 '+rr.toFixed(2)+'∶1',
    points[3]?'目标有结构依据':'目标仅为倍数投影'
  ];
  const detailOpen=el('gradeDetail')?.open;
  el('outlook').innerHTML=`<div class="pair"><strong>${s} · ${plans[p.id]}</strong><span class="status">${row.ready?'优先复核':'观望'}</span></div>
    <div class="dimensions">
      <div><small>机会质量</small><b>${score} / 100</b><small>规则评分</small></div>
      <div><small>入场时机</small><b>${state}</b><small>确认 ${count}/5</small></div>
      <div><small>历史模拟胜率</small><b>${row.history.rate}</b><small>${row.history.sample}</small></div>
    </div>
    <details id="gradeDetail" ${detailOpen?'open':''}><summary>这 ${score} 分怎么算？</summary>
    ${points.map((v,i)=>`<div><b>${v}/${[30,25,30,15][i]}</b> ${reasons[i]}</div>`).join('')}
    <p>入场时机和历史模拟胜率单列，不加分。</p></details>
    <p>${d.review.regime.label}。${condition}</p>
    <dl><dt>入场参考</dt><dd>${range}</dd><dt>止损</dt><dd class="negative">${price(p.stop)}</dd>
    ${p.targets.map((v,i)=>`<dt>${p.targetBasis==='projection'?'投影':'目标'} ${i+1}</dt><dd>${price(v)}</dd>`).join('')}
    <dt>首目标净盈亏比</dt><dd>${rr.toFixed(2)} ∶ 1</dd></dl>
    <p class="note">${state==='已错过'?'价格已越过观察范围。':pending.length?'待确认 · '+pending[0].text+'。':'五项确认已满足。'}${rr<2?' 首目标净盈亏比未达 2∶1。':''}${!points[3]?' 仅有投影目标。':''}</p>
    <a class="deep" href="/?symbol=${s}#plans">查看 ${s} 全部预案 ↗</a>`;
  renderChart(row);
}
function paint() {
  const now=Date.now();
  visible=symbols.map(s=>best(s,now)).filter(Boolean).sort(compare);
  const top=visible[0];
  const focus=visible.find(r=>r.s===pin)||top;
  if(focus?.s!==pin) pin=null;
  el('tickers').innerHTML=symbols.map(ticker).join('');
  el('follow').hidden=!pin;
  el('headline').textContent=pin?'查看候选 · '+pin:top?.ready?'优先复核 · '+top.s:'当前观望';
  el('coverage').textContent=`${visible.length}/${symbols.length} 币种参排 · ${visible.filter(r=>r.ready).length} 个通过门槛`+
    (top&&!top.ready?' · 无合格方案':'');
  el('focusGrid').hidden=!focus;
  el('ranks').innerHTML=visible.map((r,i)=>`<button class="rank" data-pick="${r.s}" aria-pressed="${r===focus}">
    <span>0${i+1}</span><strong>${r.s}</strong><span class="${r.p.side==='long'?'positive':'negative'}">${plans[r.p.id]}</span>
    <b>质量 ${r.score}</b><span>净 ${r.rr.toFixed(2)} R</span><span>模拟 ${r.history.rate}</span><span>${r.ready?'优先复核':r.state} ${r.count}/5 ›</span></button>`).join('')+
    symbols.filter(s=>!visible.some(r=>r.s===s)).map(s=>`<div class="absent">${s}　未参排 · ${snapshots.has(s)?'数据过期或暂无有效预案':'行情不可用'}</div>`).join('');
  if(focus) show(focus);
}
function notify() {
  const top=visible[0];
  const notes=[];
  if(previous?.length && top && previous[0].s!==top.s) notes.push('排行首位变为 '+top.s);
  for(const r of visible) {
    const old=previous?.find(v=>v.s===r.s && v.p.id===r.p.id);
    if(old && !old.ready && r.ready) notes.push(r.s+' 通过复核门槛');
    else if(old && old.count<5 && r.count===5) notes.push(r.s+' 五项确认完成');
    else if(old && !old.zone && r.zone) notes.push(r.s+' 进入观察区');
  }
  previous=visible;
  el('change').hidden=!notes.length;
  el('change').textContent=notes.join('　·　');
}
async function refresh(){
  if(fetching||document.hidden)return;
  fetching=true;
  try {
    await Promise.all(symbols.map(async s=>{
      try {
        const response=await fetch('/api/snapshot?symbol='+s,{cache:'no-store',signal:AbortSignal.timeout(9500)});
        const d=await response.json();
        if(!response.ok||!d.ok||d.source.instrument!==s+'-USDT') throw Error();
        snapshots.set(s,d);
      } catch { snapshots.delete(s); }
    }));
    el('sync').textContent='更新 '+new Date().toLocaleTimeString('zh-CN',{hour12:false});
    paint(); notify();
  } finally {fetching=false;}
}
el('ranks').onclick=e=>{const b=e.target.closest('[data-pick]');if(b){pin=b.dataset.pick; paint(); el('focusGrid').scrollIntoView({block:'nearest'});}};
el('follow').onclick=()=>{pin=null;paint();};
document.querySelector('.modes').onclick=e=>{if(e.target.dataset.view){mode=e.target.dataset.view;paint();MarketChart.showOutlook();}};
el('chartDetail').ontoggle=()=>{if(el('chartDetail').open)paint();};
document.addEventListener('visibilitychange',()=>{if(!document.hidden){paint();refresh();}});
refresh();
setInterval(refresh,10000);
setInterval(()=>{if(visible.some(r=>Date.now()-r.d.source.quoteAt>30000||Date.now()>=r.p.validUntil))paint();},1000);
