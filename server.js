const http=require('http'),fs=require('fs'),path=require('path');
const PORT=process.env.PORT||4173,ROOT=__dirname,cache=new Map();
const PAIRS={BTC:'XBTUSD',ETH:'ETHUSD',SOL:'SOLUSD',XRP:'XRPUSD',ADA:'ADAUSD',DOGE:'DOGEUSD',DOT:'DOTUSD',AVAX:'AVAXUSD',LINK:'LINKUSD',LTC:'LTCUSD',BCH:'BCHUSD',XLM:'XLMUSD',ATOM:'ATOMUSD',UNI:'UNIUSD',NEAR:'NEARUSD',AAVE:'AAVEUSD',ETC:'ETCUSD',FIL:'FILUSD',TRX:'TRXUSD',SHIB:'SHIBUSD',INJ:'INJUSD',ICP:'ICPUSD',ALGO:'ALGOUSD',OP:'OPUSD',ARB:'ARBUSD'};
const INTERVALS={'1m':1,'5m':5,'15m':15,'30m':30,'1h':60,'4h':240,'1d':1440,'1w':10080,'2w':21600};
function send(res,code,body,type='application/json; charset=utf-8'){res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store'});res.end(body)}
http.createServer(async(req,res)=>{const u=new URL(req.url,`http://${req.headers.host||'localhost'}`);
 if(u.pathname==='/api/klines'){
   const symbol=(u.searchParams.get('symbol')||'BTC').toUpperCase().replace(/USDT?$|USD$/,'');const interval=u.searchParams.get('interval')||'15m';
   if(!PAIRS[symbol]||!INTERVALS[interval])return send(res,400,JSON.stringify({error:'Unsupported market or timeframe'}));
   const key=symbol+interval,old=cache.get(key);if(old&&Date.now()-old.ts<4000)return send(res,200,JSON.stringify(old.payload));
   try{const r=await fetch(`https://api.kraken.com/0/public/OHLC?pair=${PAIRS[symbol]}&interval=${INTERVALS[interval]}`,{signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error('market endpoint status '+r.status);const j=await r.json();if(j.error?.length)throw Error(j.error.join(', '));const rows=Object.entries(j.result||{}).find(([k,v])=>k!=='last'&&Array.isArray(v))?.[1];if(!rows)throw Error('No OHLC data');const payload={source:'LIVE · Kraken Spot',symbol,timeframe:interval,candles:rows.slice(-240).map(x=>({t:+x[0]*1000,o:+x[1],h:+x[2],l:+x[3],c:+x[4],v:+x[6]}))};cache.set(key,{ts:Date.now(),payload});return send(res,200,JSON.stringify(payload))}
   catch(e){if(old)return send(res,200,JSON.stringify({...old.payload,source:'CACHED · آخرین دادهٔ موفق',stale:true}));return send(res,503,JSON.stringify({error:'Live public feed unavailable',detail:e.message}))}
 }
 if(u.pathname!=='/'&&u.pathname!=='/index.html')return send(res,404,'Not found','text/plain');fs.readFile(path.join(ROOT,'index.html'),(err,data)=>{if(err)return send(res,500,'Dashboard file missing','text/plain');send(res,200,data,'text/html; charset=utf-8')})
}).listen(PORT,'0.0.0.0',()=>console.log(`Advanced crypto paper dashboard on 0.0.0.0:${PORT}`));
