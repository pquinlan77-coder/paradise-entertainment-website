// Migraine SITREP Business Dashboard — Cloudflare Worker.
// Cloudflare Access must protect production AND preview URLs.
// No medical or patient data is collected or queried here.
const PROPERTY = '571027697';
const APP_ID = '6834128256';
const deny = (code, text) => new Response(text, { status: code, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
const json = (v, code=200) => new Response(JSON.stringify(v), { status: code, headers: { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' } });
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const encode = value => b64url(new TextEncoder().encode(JSON.stringify(value)));
const pemBytes = pem => Uint8Array.from(atob(pem.replace(/-----BEGIN [^-]+-----|-----END [^-]+-----|\s/g,'')), c=>c.charCodeAt(0));
async function jwt(header, payload, pem, algorithm) {
  const key = await crypto.subtle.importKey('pkcs8', pemBytes(pem), algorithm === 'RS256' ? { name:'RSASSA-PKCS1-v1_5',hash:'SHA-256' } : { name:'ECDSA',namedCurve:'P-256' }, false, ['sign']);
  const message = encode(header) + '.' + encode(payload);
  const signed = await crypto.subtle.sign(algorithm === 'RS256' ? {name:'RSASSA-PKCS1-v1_5'} : {name:'ECDSA',hash:'SHA-256'}, key, new TextEncoder().encode(message));
  return message + '.' + b64url(signed);
}
async function googleToken(env) {
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) return null;
  const account = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now()/1000);
  const assertion = await jwt({alg:'RS256',typ:'JWT'}, {iss:account.client_email,scope:'https://www.googleapis.com/auth/analytics.readonly',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600}, account.private_key, 'RS256');
  const r = await fetch('https://oauth2.googleapis.com/token', { method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion}) });
  if (!r.ok) throw Error('Google authorization failed (' + r.status + '). Check Data API access and service account permissions.');
  return (await r.json()).access_token;
}

const ISO = d => d.toISOString().slice(0,10);
function getRange(url) {
  const q=url.searchParams;
  const mode=q.get('range')||'7d';
  const now=new Date(), today=ISO(now);
  let start,end=today,label='';
  if(mode==='today') {start=today;label='Today';}
  else if(mode==='7d'||mode==='30d'){
    const n=mode==='7d'?7:30;
    start=ISO(new Date(now.getTime()-(n-1)*86400000));
    label='Last '+n+' calendar days (includes today)';
  } else if(mode==='custom'){
    start=q.get('start')||'';end=q.get('end')||'';
    if(!/^\d{4}-\d{2}-\d{2}$/.test(start)||!/^\d{4}-\d{2}-\d{2}$/.test(end)||ISO(new Date(start+'T00:00:00Z'))!==start||ISO(new Date(end+'T00:00:00Z'))!==end)throw Error('Use valid YYYY-MM-DD dates.');
    const n=Math.round((Date.parse(end)-Date.parse(start))/86400000)+1;
    if(n<1||n>31||end>today)throw Error('Custom dates must be within 31 days and cannot include future dates.');
    label=start+' through '+end;
  } else throw Error('Unknown date range.');
  return {start,end,label,mode};
}
async function gaReport(token,dimensions,metrics,range) {
  const response=await fetch('https://analyticsdata.googleapis.com/v1beta/properties/'+PROPERTY+':runReport',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({dateRanges:[{startDate:range.start,endDate:range.end}],dimensions:dimensions.map(name=>({name})),metrics:metrics.map(name=>({name})),limit:100})
  });
  if(!response.ok)throw Error('GA4 reporting error ('+response.status+').');
  return response.json();
}
function rows(r){
  return (r.rows||[]).map(x=>({label:(x.dimensionValues||[]).map(v=>v.value).join(' / '),values:(x.metricValues||[]).map(v=>Number(v.value)||0)}));
}
async function analytics(env,range){
  const token=await googleToken(env);
  if(!token)return {status:'needs_configuration',message:'Google service account not connected.',property:PROPERTY};
  const [overview,channels,pages,events,trend]=await Promise.all([
    gaReport(token,[],['activeUsers','screenPageViews','sessions'],range),
    gaReport(token,['sessionSourceMedium'],['sessions','activeUsers'],range),
    gaReport(token,['pagePath'],['screenPageViews'],range),
    gaReport(token,['eventName'],['eventCount'],range),
    gaReport(token,['date'],['activeUsers','screenPageViews'],range)
  ]);
  return {status:'connected',range:range.label,dates:{start:range.start,end:range.end},overview:rows(overview)[0]?.values||[0,0,0],channels:rows(channels),pages:rows(pages),events:rows(events),trend:rows(trend),property:PROPERTY};
}
function appleParse(bytes){
  const data=new TextDecoder().decode(bytes).replace(/^\uFEFF/,'').trim();
  const lines=data.split(/\r?\n/);
  if(lines.length<2)return {units:0,proceedsByCurrency:{}};
  const columns=lines[0].split('\t'),index=name=>columns.indexOf(name);
  const app=index('Apple Identifier'),unit=index('Units'),currency=index('Currency of Proceeds'),proceeds=index('Developer Proceeds');
  if(app<0||unit<0)throw Error('Unexpected Apple sales report format.');
  let units=0;const totals={};
  for(const line of lines.slice(1)){
    const f=line.split('\t');
    if(f[app]!==APP_ID)continue;
    const quantity=Number(f[unit])||0;units+=quantity;
    if(currency>=0&&proceeds>=0&&f[currency]){
      const code=f[currency], value=Number(f[proceeds])||0;
      totals[code]=(totals[code]||0)+(value*quantity);
    }
  }
  return {units,proceedsByCurrency:totals};
}
async function appleReport(env,range){
  if(!(env.APPLE_ISSUER_ID&&env.APPLE_KEY_ID&&env.APPLE_PRIVATE_KEY&&env.APPLE_VENDOR_NUMBER))
    return {status:'needs_configuration',message:'App Store Connect API key and vendor number not configured.',appId:APP_ID};
  const now=Math.floor(Date.now()/1000);
  const token=await jwt({alg:'ES256',kid:env.APPLE_KEY_ID,typ:'JWT'}, {iss:env.APPLE_ISSUER_ID,iat:now,exp:now+600,aud:'appstoreconnect-v1'},env.APPLE_PRIVATE_KEY,'ES256');
  // Apple daily reports generally lag. Today's report is not yet requested are not yet requested.
  const latest=ISO(new Date(Date.now()-1*86400000));
  const through=range.end<latest?range.end:latest;
  if(range.start>through)return {status:'pending',message:'Apple daily sales reports are not yet available for this date range.',dates:{start:range.start,end:range.end},units:null,days:[]};
  const dates=[];
  for(let ms=Date.parse(range.start+'T00:00:00Z');ms<=Date.parse(through+'T00:00:00Z');ms+=86400000)dates.push(ISO(new Date(ms)));
  if(dates.length>31)throw Error('Apple date range exceeds 31 days.');
  async function fetchDay(date){
    const params=new URLSearchParams({'filter[frequency]':'DAILY','filter[reportDate]':date,'filter[reportType]':'SALES','filter[reportSubType]':'SUMMARY','filter[vendorNumber]':env.APPLE_VENDOR_NUMBER,'filter[version]':'1_0'});
    const response=await fetch('https://api.appstoreconnect.apple.com/v1/salesReports?'+params,{headers:{Authorization:'Bearer '+token,Accept:'application/a-gzip'}});
    if(response.status===404)return {date,available:false,units:null,proceedsByCurrency:{}};
    if(!response.ok)throw Error('Apple daily report error ('+response.status+') on '+date);
    let bytes=await response.arrayBuffer();
    const input=new Uint8Array(bytes);
    if(input[0]===0x1f&&input[1]===0x8b){
      bytes=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    }
    return {date,available:true,...appleParse(bytes)};
  }
  const days=[];
  // Batches reduce instantaneous requests, and a selected window uses at most 31 reports.
  for(let i=0;i<dates.length;i+=5)days.push(...await Promise.all(dates.slice(i,i+5).map(fetchDay)));
  const available=days.filter(d=>d.available);
  const proceedsByCurrency={};
  let units=0;
  for(const d of available){
    units+=d.units;
    for(const [currency,amount] of Object.entries(d.proceedsByCurrency))proceedsByCurrency[currency]=(proceedsByCurrency[currency]||0)+amount;
  }
  return {status:available.length?'connected':'pending',units:available.length?units:null,proceedsByCurrency,days,dates:{start:range.start,end:range.end,through},availableDays:available.length,missingDays:days.length-available.length,message:available.length?'Apple daily sales report totals for available dates. Amounts are estimated proceeds, not payouts.':'No Apple daily sales reports were available for this range.',appId:APP_ID};
}

const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function dashboard(email) {
return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>Business Intelligence | Migraine SITREP</title><style>
:root{color-scheme:dark;font-family:Inter,system-ui,-apple-system,sans-serif;background:#0e1b28;color:#f3f3ef}*{box-sizing:border-box}body{margin:0}header{border-bottom:1px solid #304454;background:#112333}nav,.wrap{max-width:1160px;margin:auto;padding:24px}nav{display:flex;align-items:center;justify-content:space-between;gap:16px}small,.muted{color:#aabdc8}.gold{color:#e5c489}.brand{font-weight:800;letter-spacing:.04em}.wrap{padding-top:34px}h1{font-size:clamp(1.8rem,4vw,2.7rem);margin:6px 0}h2{font-size:1.15rem;margin:0 0 16px}p{line-height:1.55}.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}.panel{background:#1a3041;border:1px solid #334b5d;border-radius:15px;padding:21px}.value{font-size:2.1rem;font-weight:750;margin:10px 0}.columns{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:15px}.row{display:flex;justify-content:space-between;gap:15px;padding:12px 0;border-bottom:1px solid #34495a;font-size:.91rem}.row:last-child{border-bottom:0}a{color:#e5c489}button{background:#e5c489;color:#10212e;border:0;border-radius:8px;padding:10px 16px;font-weight:700;cursor:pointer}.status{font-size:.86rem;padding:7px 10px;border-radius:7px;background:#294453;color:#e5c489}.notice{border-left:3px solid #e5c489;padding:10px 16px;background:#182e3e;margin:20px 0}.stack{display:grid;gap:14px}.filters{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:10px 0 22px}.filters select,.filters input{background:#213648;color:#fff;border:1px solid #5b7181;border-radius:7px;padding:10px;font:inherit}.filters label{font-size:.87rem;color:#cbd6dd}.filters button{padding:9px 14px}.chart{display:flex;gap:5px;height:120px;align-items:flex-end;padding:12px 0}.bar{flex:1;min-width:4px;border-radius:4px 4px 0 0;background:#e5c489;min-height:2px}.chart-key{font-size:.8rem;color:#b8c9d3}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}.foot{font-size:.82rem;margin:30px 0;color:#aabdc8}@media(max-width:850px){.grid{grid-template-columns:repeat(2,1fr)}.columns{grid-template-columns:1fr}}@media(max-width:470px){.grid{grid-template-columns:1fr 1fr}.panel{padding:14px}.value{font-size:1.65rem}}
</style></head><body><header><nav><div><div class="brand gold">MIGRAINE SITREP</div><small>Private business dashboard</small></div><div><small>Signed in: ${esc(email)}</small></div></nav></header>
<main class="wrap"><div style="display:flex;gap:16px;justify-content:space-between;align-items:center;flex-wrap:wrap"><div><div class="gold">MARKETING & SALES</div><h1>Business intelligence</h1><p class="muted">Google Analytics and App Store Connect, in one place.</p></div><button onclick="refresh()">Refresh reports</button></div>
<div class="filters" role="group" aria-label="Reporting date range"><label for="range">Date range</label><select id="range" onchange="rangeChanged()"><option value="today">Today</option><option value="7d" selected>7 days</option><option value="30d">30 days</option><option value="custom">Custom (up to 31 days)</option></select><label for="from" id="fromlabel" hidden>From <input type="date" id="from"></label><label for="to" id="tolabel" hidden>To <input type="date" id="to"></label><span class="muted">Apple daily reports can lag by 2+ days.</span></div><div class="notice" id="status">Loading reports securely…</div>
<section class="grid"><article class="panel"><small>Website visitors · selected range</small><div class="value" id="visitors">—</div><small>GA4 active users</small></article><article class="panel"><small>Page views · selected range</small><div class="value" id="views">—</div><small>GA4 screen/page views</small></article><article class="panel"><small>App Store clicks · selected range</small><div class="value" id="clicks">—</div><small>Consent-based website event</small></article><article class="panel"><small>Apple units · selected range</small><div class="value" id="units">—</div><small>Apple sales report; delayed</small></article></section>
<section class="columns"><article class="panel"><h2>Traffic sources</h2><div id="channels" class="stack"><span class="muted">Loading…</span></div></article><article class="panel"><h2>Marketing interactions</h2><div id="events" class="stack"><span class="muted">Loading…</span></div></article><article class="panel"><h2>Most visited pages</h2><div id="pages" class="stack"><span class="muted">Loading…</span></div></article><article class="panel"><h2>Apple sales & estimated proceeds</h2><div id="apple" class="stack"><span class="muted">Loading…</span></div></article></section>
<section class="columns"><article class="panel"><h2>Daily website visits</h2><div id="webchart" class="chart" aria-label="Daily website active users"></div><div class="chart-key">GA4 daily active users · date labels on hover</div></article><article class="panel"><h2>Daily Apple app units</h2><div id="applechart" class="chart" aria-label="Apple daily units"></div><div class="chart-key">Only dates with available Apple reports are shown; missing reports are not treated as zero.</div></article></section><p class="foot">This dashboard contains aggregate marketing and sales reports only. It does not access or store anyone's migraine records. Campaign clicks and Apple purchases are different metrics. Google Analytics excludes visitors who decline website analytics.</p></main>
<script>

const el=id=>document.getElementById(id),fmt=n=>new Intl.NumberFormat('en-US').format(n||0);
function showRows(id,rows,max=7){const target=el(id);target.replaceChildren();if(!rows?.length){target.textContent='No data for selected period.';return}for(const r of rows.slice(0,max)){const line=document.createElement('div');line.className='row';const a=document.createElement('span');a.textContent=r.label;const b=document.createElement('b');b.textContent=fmt(r.values[0]);line.append(a,b);target.appendChild(line)}}
function bars(id,items){const container=el(id);container.replaceChildren();if(!items?.length){container.textContent='No data for selected period.';return}const max=Math.max(1,...items.map(i=>i.value));for(const item of items){const b=document.createElement('div');b.className='bar';b.style.height=Math.max(2,Math.round(100*item.value/max))+'%';b.title=item.date+': '+fmt(item.value);b.setAttribute('aria-label',b.title);container.appendChild(b)}}
function rangeChanged(){const custom=el('range').value==='custom';el('fromlabel').hidden=!custom;el('tolabel').hidden=!custom;if(!custom)refresh()}
async function get(url){const r=await fetch(url,{credentials:'same-origin',cache:'no-store'});const v=await r.json();if(!r.ok)throw Error(v.message||'Request failed ('+r.status+')');return v}
async function refresh(){
 const mode=el('range').value,q=new URLSearchParams({range:mode});
 if(mode==='custom'){if(!el('from').value||!el('to').value){el('status').textContent='Choose a start and end date.';return}q.set('start',el('from').value);q.set('end',el('to').value)}
 el('status').textContent='Updating reports…';const [g,a]=await Promise.allSettled([get('/api/analytics?'+q),get('/api/apple?'+q)]),messages=[];
 if(g.status==='fulfilled'){
  const v=g.value;
  if(v.status==='connected'){
   el('visitors').textContent=fmt(v.overview[0]);el('views').textContent=fmt(v.overview[1]);
   showRows('channels',v.channels);showRows('pages',v.pages);showRows('events',v.events);
   el('clicks').textContent=fmt(v.events.find(e=>e.label==='app_store_click')?.values[0]||0);
   bars('webchart',v.trend.map(i=>({date:i.label,value:i.values[0]})));
   messages.push('Google Analytics connected · '+v.range);
  }else messages.push('Google Analytics: '+v.message);
 }else{messages.push('Google Analytics error: '+g.reason.message);['channels','pages','events','webchart'].forEach(id=>el(id).textContent='Unavailable')}
 if(a.status==='fulfilled'){
  const v=a.value;
  if(v.status==='connected'){
   el('units').textContent=fmt(v.units);
   const currencies=Object.entries(v.proceedsByCurrency||{}).map(([code,n])=>code+' '+n.toFixed(2)).join(', ');
   const p=el('apple');p.replaceChildren();
   const summary=document.createElement('p');summary.textContent=fmt(v.units)+' units · estimated proceeds: '+(currencies||'No currency totals')+' · '+v.availableDays+' available daily report(s)';
   p.appendChild(summary);
   if(v.missingDays){const note=document.createElement('p');note.className='muted';note.textContent=v.missingDays+' daily report(s) unavailable in selected period.';p.appendChild(note)}
   bars('applechart',v.days.filter(d=>d.available).map(d=>({date:d.date,value:d.units})));
   messages.push('Apple: '+v.availableDays+' available sales report days');
  }else{el('units').textContent='—';el('apple').textContent=v.message;el('applechart').textContent='No available Apple reports';messages.push('Apple: '+v.status)}
 }else{el('apple').textContent='Apple reporting error: '+a.reason.message;el('applechart').textContent='Unavailable';messages.push('Apple report unavailable')}
 el('status').textContent=messages.join(' | ');
}
refresh();

</script></body></html>`;
}
export default {
  async fetch(request, env, ctx) {
    // Fail closed. A Worker without Cloudflare Access protection serves NOTHING.
    if (!ctx.access) return deny(403,'Cloudflare Access is required. Configure Worker-level Access before use.');
    const identity = await ctx.access.getIdentity();
    const email = identity?.email?.toLowerCase();
    if (!email || !env.ALLOWED_EMAIL || email !== env.ALLOWED_EMAIL.toLowerCase()) return deny(403,'Account not authorized');
    const url=new URL(request.url),path=url.pathname;
    if(request.method!=='GET')return deny(405,'Method not allowed');
    try {
      if(path==='/')return new Response(dashboard(email),{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none';",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
      if(path==='/api/analytics')return json(await analytics(env,getRange(url)));
      if(path==='/api/apple')return json(await appleReport(env,getRange(url)));
      return deny(404,'Not found');
    } catch(e) { return json({status:'error',message:String(e.message||'Reporting error').slice(0,300)},503); }
  }
};