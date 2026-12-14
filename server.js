const http = require('http');
const fs = require('fs');
const path = require('path');
const PORT = process.env.PORT || 4173;
const ROOT = __dirname;
const cache = new Map();
const TIMEFRAMES = { '1m':1, '5m':5, '15m':15, '30m':30, '1h':60, '4h':240, '1d':1440, '1w':10080 };
const FEEDS = [
  ['CoinDesk','https://www.coindesk.com/arc/outboundfeeds/rss/?outputType=xml'],
  ['Cointelegraph','https://cointelegraph.com/rss'],
  ['The Block','https://www.theblock.co/rss.xml'],
  ['Decrypt','https://decrypt.co/feed']
];
function send(res, code, body, type='application/json; charset=utf-8') {
  res.writeHead(code, {'Content-Type':type, 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'});
  res.end(body);
}
function cleanXml(s='') {
  return s.replace(/<!\[CDATA\[|\]\]>/g,'').replace(/<[^>]+>/g,' ')
    .replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'")
    .replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&#\d+;/g,' ').replace(/\s+/g,' ').trim();
}
function tag(block, name) {
  const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`,'i').exec(block);
  return m ? cleanXml(m[1]) : '';
}
async function getMarkets() {
  const c=cache.get('markets'); if(c && Date.now()-c.ts<10*60e3) return c.data;
  const r=await fetch('https://api.kraken.com/0/public/AssetPairs',{signal:AbortSignal.timeout(12000)});
  if(!r.ok) throw Error('Kraken market list HTTP '+r.status);
  const j=await r.json(); if(j.error?.length) throw Error(j.error.join(', '));
  const markets=Object.entries(j.result||{}).flatMap(([key,v])=>{
    if(v.status!=='online'||!v.wsname||!v.wsname.endsWith('/USD')) return [];
    const [raw]=v.wsname.split('/');
    if(!raw||raw.includes('.')) return [];
    const base=raw==='XBT'?'BTC':raw;
    return [{id:v.altname||key,base,display:`${base}/USD`,tv:`KRAKEN:${base==='BTC'?'BTC':base}USD`}];
  }).filter((x,i,a)=>a.findIndex(y=>y.base===x.base)===i).sort((a,b)=>a.base.localeCompare(b.base));
  const data={source:'Kraken Spot USD',markets}; cache.set('markets',{ts:Date.now(),data}); return data;
}
http.createServer(async(req,res)=>{
  const u=new URL(req.url,`http://${req.headers.host||'localhost'}`);
  if(u.pathname==='/api/markets') {
    try { return send(res,200,JSON.stringify(await getMarkets())); }
    catch(e){ const c=cache.get('markets'); if(c) return send(res,200,JSON.stringify({...c.data,stale:true})); return send(res,503,JSON.stringify({error:'Market list unavailable',detail:e.message})); }
  }
  if(u.pathname==='/api/ticker') {
    const pair=(u.searchParams.get('pair')||'XBTUSD').toUpperCase();
    if(!/^[A-Z0-9.]{2,24}$/.test(pair)) return send(res,400,JSON.stringify({error:'Invalid pair'}));
    const key='ticker:'+pair,old=cache.get(key);if(old&&Date.now()-old.ts<2500)return send(res,200,JSON.stringify(old.data));
    try{const r=await fetch(`https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(pair)}`,{signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error('Kraken ticker HTTP '+r.status);const j=await r.json();if(j.error?.length)throw Error(j.error.join(', '));const ticker=Object.values(j.result||{})[0];if(!ticker)throw Error('No ticker data');const data={pair,price:+ticker.c[0],high:+ticker.h[1],low:+ticker.l[1],volume:+ticker.v[1],source:'Kraken Spot'};cache.set(key,{ts:Date.now(),data});return send(res,200,JSON.stringify(data));}
    catch(e){if(old)return send(res,200,JSON.stringify({...old.data,stale:true}));return send(res,503,JSON.stringify({error:'Ticker unavailable',detail:e.message}));}
  }
  if(u.pathname==='/api/klines') {
    const pair=(u.searchParams.get('pair')||'XBTUSD').toUpperCase();
    const interval=u.searchParams.get('interval')||'15m';
    if(!/^[A-Z0-9.]{2,24}$/.test(pair)||!TIMEFRAMES[interval]) return send(res,400,JSON.stringify({error:'Unsupported pair or timeframe'}));
    const key=`ohlc:${pair}:${interval}`, old=cache.get(key);
    if(old&&Date.now()-old.ts<8000) return send(res,200,JSON.stringify(old.data));
    try {
      const r=await fetch(`https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(pair)}&interval=${TIMEFRAMES[interval]}`,{signal:AbortSignal.timeout(10000)});
      if(!r.ok) throw Error('Kraken OHLC HTTP '+r.status);
      const j=await r.json(); if(j.error?.length) throw Error(j.error.join(', '));
      const rows=Object.entries(j.result||{}).find(([k,v])=>k!=='last'&&Array.isArray(v))?.[1];
      if(!rows?.length) throw Error('No candle data for this pair');
      const data={pair,timeframe:interval,source:'Kraken Spot',candles:rows.slice(-240).map(x=>({t:+x[0]*1000,o:+x[1],h:+x[2],l:+x[3],c:+x[4],v:+x[6]}))};
      cache.set(key,{ts:Date.now(),data}); return send(res,200,JSON.stringify(data));
    } catch(e) { if(old) return send(res,200,JSON.stringify({...old.data,stale:true})); return send(res,503,JSON.stringify({error:'Candle feed unavailable',detail:e.message})); }
  }
  if(u.pathname==='/api/news') {
    const old=cache.get('news'); if(old&&Date.now()-old.ts<90e3) return send(res,200,JSON.stringify(old.data));
    const results=await Promise.allSettled(FEEDS.map(async([source,url])=>{
      const r=await fetch(url,{headers:{'User-Agent':'MarketResearchDashboard/1.0'},signal:AbortSignal.timeout(9000)});
      if(!r.ok) throw Error(source+' RSS HTTP '+r.status);
      const xml=await r.text(), items=[]; let re=/<item\b[^>]*>([\s\S]*?)<\/item>/gi,m;
      while((m=re.exec(xml))&&items.length<18){const b=m[1];const title=tag(b,'title'),link=tag(b,'link'),date=tag(b,'pubDate'),description=tag(b,'description');if(title&&/^https?:\/\//i.test(link))items.push({title,link,date,description,source});}
      return items;
    }));
    let items=results.flatMap(x=>x.status==='fulfilled'?x.value:[]);
    items.sort((a,b)=>(Date.parse(b.date)||0)-(Date.parse(a.date)||0));
    items=items.filter((x,i,a)=>a.findIndex(y=>y.title===x.title)===i).slice(0,24);
    if(!items.length){if(old)return send(res,200,JSON.stringify({...old.data,stale:true}));return send(res,503,JSON.stringify({error:'News feeds temporarily unavailable'}));}
    const data={source:'CoinDesk · Cointelegraph · The Block · Decrypt',items};cache.set('news',{ts:Date.now(),data});return send(res,200,JSON.stringify(data));
  }
  if(u.pathname!=='/'&&u.pathname!=='/index.html') return send(res,404,'Not found','text/plain; charset=utf-8');
  fs.readFile(path.join(ROOT,'index.html'),(err,data)=>{if(err)return send(res,500,'index.html missing','text/plain; charset=utf-8');send(res,200,data,'text/html; charset=utf-8');});
}).listen(PORT,'0.0.0.0',()=>console.log(`Crypto signal dashboard listening on 0.0.0.0:${PORT}`));
