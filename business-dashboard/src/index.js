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
async function gaReport(env, token, dimensions, metrics, start='7daysAgo') {
  const response = await fetch('https://analyticsdata.googleapis.com/v1beta/properties/'+PROPERTY+':runReport', {
    method:'POST', headers:{ Authorization:'Bearer '+token,'Content-Type':'application/json' },
    body:JSON.stringify({dateRanges:[{startDate:start,endDate:'yesterday'}],dimensions:dimensions.map(name=>({name})),metrics:metrics.map(name=>({name})),limit:100})
  });
  if (!response.ok) throw Error('GA4 report unavailable ('+response.status+'). Check access to property '+PROPERTY+'.');
  return response.json();
}
function rows(r) {
  return (r.rows||[]).map(x=>({label:(x.dimensionValues||[]).map(v=>v.value).join(' / '),values:(x.metricValues||[]).map(v=>Number(v.value)||0)}));
}
async function analytics(env) {
  const token=await googleToken(env);
  if(!token) return { status:'needs_configuration',message:'Google service account not connected.',property:PROPERTY };
  const [overview,channels,pages,events,trend] = await Promise.all([
    gaReport(env,token,[],['activeUsers','screenPageViews','sessions']),
    gaReport(env,token,['sessionSourceMedium'],['sessions','activeUsers']),
    gaReport(env,token,['pagePath'],['screenPageViews']),
    gaReport(env,token,['eventName'],['eventCount']),
    gaReport(env,token,['date'],['activeUsers','screenPageViews'])
  ]);
  return {status:'connected',range:'Previous 7 complete days',overview:rows(overview)[0]?.values||[0,0,0],channels:rows(channels),pages:rows(pages),events:rows(events),trend:rows(trend),property:PROPERTY};
}
async function appleReport(env) {
  if(!(env.APPLE_ISSUER_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY && env.APPLE_VENDOR_NUMBER))
    return {status:'needs_configuration',message:'App Store Connect API key and vendor number not configured.',appId:APP_ID};
  const now=Math.floor(Date.now()/1000);
  const auth=await jwt({alg:'ES256',kid:env.APPLE_KEY_ID,typ:'JWT'}, {iss:env.APPLE_ISSUER_ID,iat:now,exp:now+600,aud:'appstoreconnect-v1'},env.APPLE_PRIVATE_KEY,'ES256');
  const date=new Date(Date.now()-2*86400000).toISOString().slice(0,10); // allow reporting lag
  const params=new URLSearchParams({'filter[frequency]':'DAILY','filter[reportDate]':date,'filter[reportType]':'SALES','filter[reportSubType]':'SUMMARY','filter[vendorNumber]':env.APPLE_VENDOR_NUMBER,'filter[version]':'1_0'});
  const response=await fetch('https://api.appstoreconnect.apple.com/v1/salesReports?'+params,{headers:{Authorization:'Bearer '+auth,Accept:'application/a-gzip'}});
  if(response.status===404) return {status:'pending',date,message:'No Apple report available for the requested day.',appId:APP_ID};
  if(!response.ok) throw Error('App Store Connect sales report unavailable ('+response.status+').');
  let bytes=await response.arrayBuffer();
  const input=new Uint8Array(bytes);
  if(input[0]===0x1f && input[1]===0x8b) {
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes=await new Response(stream).arrayBuffer();
  }
  const lines=new TextDecoder().decode(bytes).replace(/^\uFEFF/,'').trim().split(/\r?\n/);
  if(lines.length<2)return {status:'pending',date,message:'Apple report contains no rows for this date.'};
  const columns=lines[0].split('\t');
  const ix=k=>columns.indexOf(k);
  const appIndex=ix('Apple Identifier'),unitIndex=ix('Units'),currencyIndex=ix('Currency of Proceeds'),proceedsIndex=ix('Developer Proceeds');
  if(appIndex<0||unitIndex<0)throw Error('Apple report has an unexpected column layout.');
  let units=0;const byCurrency={};
  for(const line of lines.slice(1)){
    const fields=line.split('\t');
    if(fields[appIndex]!==APP_ID)continue;
    const n=Number(fields[unitIndex])||0;units+=n;
    if(currencyIndex>=0 && proceedsIndex>=0 && fields[currencyIndex]){
      const code=fields[currencyIndex], amount=Number(fields[proceedsIndex])||0;
      byCurrency[code]=(byCurrency[code]||0)+amount*n;
    }
  }
  return {status:'connected',date,units,proceedsByCurrency:byCurrency,message:'Daily sales report. Units and estimated proceeds are not a real-time revenue or payout statement.',appId:APP_ID};
}
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function dashboard(email) {
return \`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>Business Intelligence | Migraine SITREP</title><style>
:root{color-scheme:dark;font-family:Inter,system-ui,-apple-system,sans-serif;background:#0e1b28;color:#f3f3ef}*{box-sizing:border-box}body{margin:0}header{border-bottom:1px solid #304454;background:#112333}nav,.wrap{max-width:1160px;margin:auto;padding:24px}nav{display:flex;align-items:center;justify-content:space-between;gap:16px}small,.muted{color:#aabdc8}.gold{color:#e5c489}.brand{font-weight:800;letter-spacing:.04em}.wrap{padding-top:34px}h1{font-size:clamp(1.8rem,4vw,2.7rem);margin:6px 0}h2{font-size:1.15rem;margin:0 0 16px}p{line-height:1.55}.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}.panel{background:#1a3041;border:1px solid #334b5d;border-radius:15px;padding:21px}.value{font-size:2.1rem;font-weight:750;margin:10px 0}.columns{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:15px}.row{display:flex;justify-content:space-between;gap:15px;padding:12px 0;border-bottom:1px solid #34495a;font-size:.91rem}.row:last-child{border-bottom:0}a{color:#e5c489}button{background:#e5c489;color:#10212e;border:0;border-radius:8px;padding:10px 16px;font-weight:700;cursor:pointer}.status{font-size:.86rem;padding:7px 10px;border-radius:7px;background:#294453;color:#e5c489}.notice{border-left:3px solid #e5c489;padding:10px 16px;background:#182e3e;margin:20px 0}.stack{display:grid;gap:14px}.foot{font-size:.82rem;margin:30px 0;color:#aabdc8}@media(max-width:850px){.grid{grid-template-columns:repeat(2,1fr)}.columns{grid-template-columns:1fr}}@media(max-width:470px){.grid{grid-template-columns:1fr 1fr}.panel{padding:14px}.value{font-size:1.65rem}}
</style></head><body><header><nav><div><div class="brand gold">MIGRAINE SITREP</div><small>Private business dashboard</small></div><div><small>Signed in: \${esc(email)}</small></div></nav></header>
<main class="wrap"><div style="display:flex;gap:16px;justify-content:space-between;align-items:center;flex-wrap:wrap"><div><div class="gold">MARKETING & SALES</div><h1>Business intelligence</h1><p class="muted">Google Analytics and App Store Connect, in one place.</p></div><button onclick="refresh()">Refresh reports</button></div>
<div class="notice" id="status">Loading reports securely…</div>
<section class="grid"><article class="panel"><small>Website visitors · 7d</small><div class="value" id="visitors">—</div><small>GA4 active users</small></article><article class="panel"><small>Page views · 7d</small><div class="value" id="views">—</div><small>GA4 screen/page views</small></article><article class="panel"><small>App Store clicks · 7d</small><div class="value" id="clicks">—</div><small>Consent-based website event</small></article><article class="panel"><small>Apple units · latest day</small><div class="value" id="units">—</div><small>Apple sales report; delayed</small></article></section>
<section class="columns"><article class="panel"><h2>Traffic sources</h2><div id="channels" class="stack"><span class="muted">Loading…</span></div></article><article class="panel"><h2>Marketing interactions</h2><div id="events" class="stack"><span class="muted">Loading…</span></div></article><article class="panel"><h2>Most visited pages</h2><div id="pages" class="stack"><span class="muted">Loading…</span></div></article><article class="panel"><h2>Apple sales & estimated proceeds</h2><div id="apple" class="stack"><span class="muted">Loading…</span></div></article></section>
<p class="foot">This dashboard contains aggregate marketing and sales reports only. It does not access or store anyone's migraine records. Campaign clicks and Apple purchases are different metrics. Google Analytics excludes visitors who decline website analytics.</p></main>
<script>
const el=id=>document.getElementById(id);const fmt=n=>new Intl.NumberFormat('en-US').format(n||0);
function showRows(id,rows,max=7){const target=el(id);target.replaceChildren();if(!rows?.length){target.textContent='No data for selected period.';return}for(const r of rows.slice(0,max)){const line=document.createElement('div');line.className='row';const a=document.createElement('span');a.textContent=r.label;const b=document.createElement('b');b.textContent=fmt(r.values[0]);line.append(a,b);target.appendChild(line)}}
async function get(url){const r=await fetch(url,{credentials:'same-origin',cache:'no-store'});if(!r.ok)throw Error('Request failed ('+r.status+')');return r.json()}
async function refresh(){el('status').textContent='Updating reports…';const [g,a]=await Promise.allSettled([get('/api/analytics'),get('/api/apple')]);const messages=[];
if(g.status==='fulfilled'){const v=g.value;if(v.status==='connected'){el('visitors').textContent=fmt(v.overview[0]);el('views').textContent=fmt(v.overview[1]);showRows('channels',v.channels);showRows('pages',v.pages);showRows('events',v.events);el('clicks').textContent=fmt(v.events.find(e=>e.label==='app_store_click')?.values[0]||0);messages.push('Google Analytics connected · '+v.range)}else{messages.push('Google Analytics: '+v.message);['channels','pages','events'].forEach(id=>el(id).textContent='Not connected')}}else{messages.push('Google Analytics error: '+g.reason.message);['channels','pages','events'].forEach(id=>el(id).textContent='Unavailable')}
if(a.status==='fulfilled'){const v=a.value;if(v.status==='connected'){el('units').textContent=fmt(v.units);const entries=Object.entries(v.proceedsByCurrency||{});el('apple').textContent='Daily report: '+v.date+' · '+fmt(v.units)+' units'+(entries.length?' · estimated proceeds: '+entries.map(([code,n])=>code+' '+n.toFixed(2)).join(', '):'');messages.push('Apple report: '+v.date)}else{el('apple').textContent=v.message;messages.push('Apple: '+v.status)}}else{el('apple').textContent='Apple reporting error: '+a.reason.message;messages.push('Apple report unavailable')}
el('status').textContent=messages.join(' | ')}
refresh();
</script></body></html>\`;
}
export default {
  async fetch(request, env, ctx) {
    // Fail closed. A Worker without Cloudflare Access protection serves NOTHING.
    if (!ctx.access) return deny(403,'Cloudflare Access is required. Configure Worker-level Access before use.');
    const identity = await ctx.access.getIdentity();
    const email = identity?.email?.toLowerCase();
    if (!email || !env.ALLOWED_EMAIL || email !== env.ALLOWED_EMAIL.toLowerCase()) return deny(403,'Account not authorized');
    const path=new URL(request.url).pathname;
    if(request.method!=='GET')return deny(405,'Method not allowed');
    try {
      if(path==='/')return new Response(dashboard(email),{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none';",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
      if(path==='/api/analytics')return json(await analytics(env));
      if(path==='/api/apple')return json(await appleReport(env));
      return deny(404,'Not found');
    } catch(e) { return json({status:'error',message:String(e.message||'Reporting error').slice(0,300)},503); }
  }
};