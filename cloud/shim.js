/* Cloud runtime for Tasty Catering (Cloudflare Pages + Supabase).
   Replaces the Claude artifact runtime (window.claude):
   - db: Supabase table public.docs (col, id, data) with realtime sync, staff log in with email + password
   - sample (AI): Supabase Edge Function "ai"; the provider API key stays on the server
   - downloads: normal browser downloads */
(function(){
  const cfg=window.TASTY_CLOUD||{};
  const sb=(window.tastySupabase||window.supabase).createClient(cfg.url,cfg.anonKey,{auth:{persistSession:true,autoRefreshToken:true}});
  let user=null,role='staff',owner=false,ownerErr='';
  async function loadRole(){try{const {data}=await sb.from('staff_roles').select('role').eq('email',String(user.email||'').toLowerCase()).range(0,0);role=(data&&data[0]&&data[0].role)||'staff'}catch(e){role='staff'}
    /* main account: the only one that may change saved payment e-mails (also enforced by the database) */
    /* keep the last answer until the new one arrives, and tell the page when it changes */
    const was=owner+ownerErr;let ow=false,oe='';if(role==='admin')try{const {data,error}=await sb.rpc('is_owner');if(error){oe=error.code==='PGRST202'?'nosql':error.message||'error';ow=oe!=='nosql'&&owner}else ow=data===true}catch(e){oe=e.message||String(e);ow=owner}
    owner=ow;ownerErr=oe;if(owner+ownerErr!==was)window.dispatchEvent(new Event('tasty-owner'))}
  const T=(zh,en)=>((localStorage.getItem('tasty-lang')||'0')==='0'?zh:en);
  /* ---- login gate ---- */
  const css='.tl-ov{position:fixed;inset:0;z-index:9999;background:#f4f6f3;display:flex;align-items:center;justify-content:center;padding:16px;font:15px/1.5 "Noto Sans","Noto Sans SC",Arial,sans-serif;color:#17201a}.tl-box{background:#fff;border:1px solid #d9e0da;border-radius:14px;padding:24px;width:100%;max-width:360px;box-shadow:0 8px 30px rgba(0,0,0,.08)}.tl-box h1{font-size:20px;margin:0 0 4px}.tl-box p{margin:0 0 16px;color:#5a665d;font-size:13px}.tl-box label{display:block;font-size:13px;color:#5a665d;margin:10px 0 4px}.tl-box input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #c9d2cb;border-radius:8px;font:inherit}.tl-box button{margin-top:16px;width:100%;padding:11px;border:0;border-radius:8px;background:#1f6b3d;color:#fff;font:inherit;font-weight:600;cursor:pointer}.tl-err{color:#b3261e;font-size:13px;min-height:18px;margin-top:8px}@media (prefers-color-scheme:dark){.tl-ov{background:#0f1512;color:#e6ece7}.tl-box{background:#18201b;border-color:#2b352e}.tl-box input{background:#0f1512;color:#e6ece7;border-color:#36423a}}';
  function gate(){return new Promise(res=>{
    const st=document.createElement('style');st.textContent=css;document.head.appendChild(st);
    const ov=document.createElement('div');ov.className='tl-ov';
    ov.innerHTML='<form class="tl-box"><h1>Tasty Catering</h1><p>'+T('员工登入','Staff sign in')+'</p><label>Email</label><input name="e" type="email" autocomplete="username" required><label>'+T('密码','Password')+'</label><input name="p" type="password" autocomplete="current-password" required><button>'+T('登入','Sign in')+'</button><div class="tl-err"></div></form>';
    let kicked=false;try{kicked=localStorage.getItem('tasty-kicked')==='1';localStorage.removeItem('tasty-kicked')}catch(e){}
    if(kicked)ov.querySelector('.tl-err').textContent=T('这个账号已被停用或删除，请联系管理员。','This account was deactivated or removed. Please contact your admin.');
    const f=ov.querySelector('form');
    f.onsubmit=async ev=>{ev.preventDefault();const b=f.querySelector('button');b.disabled=true;f.querySelector('.tl-err').textContent='';
      const {data,error}=await sb.auth.signInWithPassword({email:f.e.value.trim(),password:f.p.value});b.disabled=false;
      if(error){f.querySelector('.tl-err').textContent=T('登入失败：','Sign-in failed: ')+error.message;return}
      user=data.user;ov.remove();res(user)};
    const show=()=>document.body.appendChild(ov);
    if(document.body)show();else document.addEventListener('DOMContentLoaded',show)})}
  const ready=(async()=>{const {data}=await sb.auth.getSession();if(data&&data.session)user=data.session.user;else await gate();await loadRole();return user})();
  /* deactivated / deleted accounts are signed out at once; a changed role reloads the page */
  let kicking=false;
  async function checkActive(){if(!user||kicking)return;try{const {data,error}=await sb.rpc('is_active');
      if(!error&&data===false){kicking=true;try{localStorage.setItem('tasty-kicked','1')}catch(e){}await sb.auth.signOut({scope:'local'});location.reload();return}
      const was=role;await loadRole();if(role!==was)location.reload()}catch(e){}}
  ready.then(()=>{checkActive();setInterval(checkActive,30000)});
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){checkActive();touch()}});
  /* time of last use, at most every 2 minutes and only while the page is open in front (nothing else is recorded) */
  let touched=0;
  function touch(){if(!user||kicking||document.visibilityState!=='visible'||Date.now()-touched<115e3)return;touched=Date.now();sb.rpc('seen_touch').then(()=>{},()=>{})}
  ready.then(()=>{touch();setInterval(touch,30000)});
  sb.auth.onAuthStateChange((ev,session)=>{if(ev==='SIGNED_OUT'){try{localStorage.removeItem('tasty-catering-v1')}catch(e){}cacheClear().finally(()=>location.reload())}});
  /* requests still running, and AI answers received: the page does not update itself over them */
  let running=0,aiDone=0;const track=async p=>{running++;try{return await p}finally{running--}};
  /* ---- browser storage: changes not uploaded yet ("out") and a copy of the records ("docs") ---- */
  const idb=new Promise(res=>{try{const r=indexedDB.open('tasty-cloud',1);r.onupgradeneeded=()=>{r.result.createObjectStore('out');r.result.createObjectStore('docs')};r.onsuccess=()=>res(r.result);r.onerror=r.onblocked=()=>res(null)}catch(e){res(null)}});
  /* f(store) → the request whose result is wanted; null when the browser has no storage */
  const idbDo=async(name,mode,f)=>{const d=await idb;if(!d)return null;return new Promise(res=>{try{const x=d.transaction(name,mode),q=f(x.objectStore(name));x.oncomplete=()=>res(q&&'result' in q?q.result===undefined?true:q.result:true);x.onerror=x.onabort=()=>res(null)}catch(e){res(null)}})};
  const cacheKey=(c,id)=>[user.email,role,c,id];
  const cachePut=l=>idbDo('docs','readwrite',s=>{l.forEach(([c,id,v,data])=>s.put({v,data},cacheKey(c,id)))});
  const cacheDel=(c,ids)=>idbDo('docs','readwrite',s=>{ids.forEach(id=>s.delete(cacheKey(c,id)))});
  const cacheClear=()=>Promise.race([idbDo('docs','readwrite',s=>s.clear()),new Promise(r=>setTimeout(r,1500))]);
  /* copies kept for another account or role are removed */
  const cacheTidy=()=>idbDo('docs','readwrite',s=>{const q=s.openKeyCursor();q.onsuccess=()=>{const k=q.result;if(!k)return;if(k.key[0]!==user.email||k.key[1]!==role)s.delete(k.key);k.continue()}});
  const cacheGet=async c=>{const m=await idbDo('docs','readonly',s=>{const out=[],q=s.openCursor(IDBKeyRange.bound([user.email,role,c],[user.email,role,c,[]]));q.onsuccess=()=>{const k=q.result;if(k){out.push([k.key[3],k.value]);k.continue()}};return {result:out}});return Array.isArray(m)?m:[]};
  /* ---- db adapter (same surface the app uses from the Claude runtime) ---- */
  const snaps={};// col -> {map, ver, subs:[{cb,err}]}; map = what the database holds, ver = its time of last change
  /* pending changes are shown on top of what the database holds */
  const emit=c=>{const s=snaps[c];if(!s)return;const m={...s.map};out.forEach(e=>{if(e.c!==c)return;if(e.op==='del')delete m[e.id];else m[e.id]=e.data});
    const docs=Object.entries(m).map(([id,d])=>({id,data:()=>d}));s.subs.forEach(x=>{try{x.cb({docs})}catch(e){console.error(e)}})};
  /* recent versions of each record, to tell what each person changed when two save at the same time */
  const MERGE=['orders','recipes','ingredients','purchases','pricebook','customers','menus','checks','hrstaff','hratt','hrkpi','hrset','hrprof','hrpay'],vers=new Map();
  const remember=(c,id,d)=>{if(!d||!d.updatedAt||!MERGE.includes(c))return;const k=c+'|'+id,l=vers.get(k)||[];if(l.some(x=>x.updatedAt===d.updatedAt))return;l.push(d);if(l.length>8)l.shift();vers.set(k,l)};
  const version=(c,id,at)=>(vers.get(c+'|'+id)||[]).find(x=>x.updatedAt===at);
  /* ---- loading: ask what changed, then fetch only that (supabase/update-2026-12-sync.sql; without it everything is fetched) ---- */
  let INDEX=true,stateP=null;
  const state=()=>stateP=stateP||new Promise((res,rej)=>setTimeout(async()=>{stateP=null;try{if(!INDEX)return res(null);const {data,error}=await sb.rpc('docs_state');if(error){if(error.code!=='PGRST202')throw error;INDEX=false;return res(null)}
    res(data&&typeof data==='object'?data:null)}catch(e){rej(e)}},20));
  async function fetchAll(c){const rows=[];for(let from=0;;from+=1000){const {data,error}=await sb.from('docs').select('id,data,updated_at').eq('col',c).order('id').range(from,from+999);if(error)throw error;rows.push(...data);if(data.length<1000)break}return rows}
  async function fetchIds(c,ids){const parts=[];for(let i=0;i<ids.length;i+=60)parts.push(ids.slice(i,i+60));const rows=[];
    for(let i=0;i<parts.length;i+=4)(await Promise.all(parts.slice(i,i+4).map(async p=>{const {data,error}=await sb.from('docs').select('id,data,updated_at').eq('col',c).in('id',p).range(0,999);if(error)throw error;return data}))).forEach(l=>rows.push(...l));return rows}
  const at=r=>Date.parse(r.updated_at)||0;
  async function loadOnce(c){const s=snaps[c];s.live=new Set();const st=await state();let map={},ver={},rows=null;
    if(st){const h=st[c]||'';if(s.hash===h)return;
      if(s.hash===undefined){(await cacheGet(c)).forEach(([id,x])=>{map[id]=x.data;ver[id]=x.v})}else{map={...s.map};ver={...s.ver}}
      if(h){const {data:ix,error}=await sb.rpc('docs_index',{c});if(error)throw error;const now=new Map(ix),gone=Object.keys(map).filter(id=>!now.has(id));gone.forEach(id=>{delete map[id];delete ver[id]});
        const need=ix.filter(([id,v])=>!map[id]||ver[id]!==v).map(x=>x[0]);rows=need.length>ix.length*.6?await fetchAll(c):need.length?await fetchIds(c,need):[];if(gone.length)cacheDel(c,gone)}
      else{const g=Object.keys(map);if(g.length)cacheDel(c,g);map={};ver={};rows=[]}
      rows.forEach(r=>{map[r.id]=r.data;ver[r.id]=at(r)});if(rows.length)cachePut(rows.map(r=>[c,r.id,at(r),r.data]));s.hash=h
    }else{(await fetchAll(c)).forEach(r=>{map[r.id]=r.data;ver[r.id]=at(r)});s.hash=undefined}
    /* what arrived live while loading is newer */
    s.live.forEach(id=>{if(id in s.map){map[id]=s.map[id];ver[id]=s.ver[id]}else{delete map[id];delete ver[id]}});
    s.map=map;s.ver=ver;Object.entries(map).forEach(([id,d])=>remember(c,id,d));emit(c)}
  /* one load at a time for each collection; a request made meanwhile runs once afterwards */
  function load(c){const s=snaps[c];if(s.busy){s.again=true;return s.busy}
    return s.busy=(async()=>{try{do{s.again=false;await loadOnce(c)}while(s.again)}finally{s.busy=null}})()}
  const setLive=(c,id,data,v)=>{const s=snaps[c];if(!s)return;if(s.live)s.live.add(id);if(data===undefined){delete s.map[id];delete s.ver[id];if(INDEX)cacheDel(c,[id])}else{s.map[id]=data;s.ver[id]=v||0;remember(c,id,data);if(INDEX&&v)cachePut([[c,id,v,data]])}};
  let channel=null;
  function listen(){if(channel)return;channel=sb.channel('docs-all').on('postgres_changes',{event:'*',schema:'public',table:'docs'},p=>{
      const r=p.eventType==='DELETE'?p.old:p.new;const s=r&&snaps[r.col];if(!s)return;
      if(p.eventType==='DELETE')setLive(r.col,r.id);
      else if(!r.data){s.hash=null;load(r.col).catch(()=>{});return}/* too big for a live message */
      else if(INDEX&&at(r)<(s.ver[r.id]||0))return;/* older than what is here */
      else setLive(r.col,r.id,r.data,at(r));
      emit(r.col);
      /* the main account changed who may see payment e-mails: ask the database again */
      if(r.col==='settings'&&r.id==='pmshare'&&snaps.paymail)load('paymail').catch(()=>{})})
    .subscribe(st=>{if(st==='SUBSCRIBED')Object.keys(snaps).forEach(c=>load(c).catch(()=>{}))})}
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){Object.keys(snaps).forEach(c=>load(c).catch(()=>{}));flush(true)}});
  /* ---- saving: every change waits in "out" until the database has it, also across a reload ---- */
  const out=[];const tab=Math.random().toString(36).slice(2);let seq=0;
  try{navigator.locks.request('tasty-tab-'+tab,()=>new Promise(()=>{}))}catch(e){}
  const keep=e=>{const {res,rej,going,saved,...x}=e;e.saved=idbDo('out','readwrite',s=>s.put(x,e.k)).then(r=>{e.safe=!!r})};
  const drop=e=>{const i=out.indexOf(e);if(i>=0)out.splice(i,1);Promise.resolve(e.saved).then(()=>idbDo('out','readwrite',s=>s.delete(e.k)))};
  const tell=()=>window.dispatchEvent(new Event('tasty-outbox'));
  const waiting=()=>out.filter(e=>e.fails).length;
  /* changes left by a closed page of the same person */
  const adopt=async()=>{const run=async()=>{let open=[];try{open=(await navigator.locks.query()).held.map(l=>l.name)}catch(e){if(seq)return}
      const old=await idbDo('out','readonly',s=>s.getAll());if(!Array.isArray(old))return;const cols=new Set();
      for(const x of old.sort((a,b)=>a.when-b.when)){if(x.who!==user.email||x.tab===tab||open.includes('tasty-tab-'+x.tab))continue;
        const k0=x.k,e={...x,tab,k:tab+'-'+(++seq),fails:0};out.push(e);keep(e);await e.saved;if(e.safe)await idbDo('out','readwrite',s=>s.delete(k0));cols.add(x.c)}
      cols.forEach(emit)};
    try{if(navigator.locks)await navigator.locks.request('tasty-adopt',run);else await run()}catch(e){}flush()};
  function queue(c,id,op,data,o={}){return new Promise((res,rej)=>{
      const w=out.find(e=>e.c===c&&e.id===id&&!e.going);
      if(w){if(w.data)w.past.push(w.data.updatedAt);w.op=op;w.data=data;w.auto=w.auto&&!!o.auto;w.base=w.base0;const r0=w.res,j0=w.rej;w.res=()=>{r0&&r0();res()};w.rej=x=>{j0&&j0(x);rej(x)};keep(w)}
      else{const e={k:tab+'-'+(++seq),tab,who:user.email,when:Date.now(),c,id,op,data,auto:!!o.auto,base:o.base?version(c,id,o.base)||null:null,past:[],fails:0,res,rej};e.base0=e.base;out.push(e);keep(e)}
      if(data)remember(c,id,data);flush()})}
  const later=e=>{const x=new Error(e.message||'offline');x.later=true;return x};
  /* no connection, server busy or login being renewed: try again. Anything else is a real refusal */
  async function send(b,big){const ac=new AbortController(),tm=setTimeout(()=>ac.abort(),big?180e3:45e3);
    try{const r=await track(b.abortSignal?b.abortSignal(ac.signal):b);if(r&&r.error){const st=r.status||0,cd=String(r.error.code||'');if((!cd&&!st)||st>=500||[401,408,429].includes(st)||/^PGRST30/.test(cd))throw later(r.error);throw r.error}return r||{}}
    catch(e){if(e.name==='AbortError'||e instanceof TypeError)throw later(e);throw e}finally{clearTimeout(tm)}}
  const isObj=x=>x&&typeof x==='object'&&!Array.isArray(x),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)||(isObj(a)&&isObj(b)&&Object.keys({...a,...b}).every(k=>same(a[k],b[k])));
  const AUTO=['updatedAt','calAt','buyAt','est','chg'];
  /* what each side changed since the common version b; keys = changed by both, differently */
  function merge(b,mine,theirs,pre=''){const o={},keys=[];Object.keys({...theirs,...mine}).forEach(k=>{let v;const M=mine[k],H=theirs[k],B=b[k];
      if(same(M,H)||same(H,B)||(!pre&&AUTO.includes(k)))v=M;else if(same(M,B))v=H;
      else if(isObj(M)&&isObj(H)){const r=merge(isObj(B)?B:{},M,H,pre+k+'.');v=r.o;keys.push(...r.keys)}
      else{v=M;keys.push(pre+k)}
      if(v!==undefined)o[k]=v});return {o,keys}}
  const setPath=(o,p,v)=>{const l=p.split('.'),z=l.pop();const t=l.reduce((a,k)=>a[k],o);if(v===undefined)delete t[z];else t[z]=v},getPath=(o,p)=>p.split('.').reduce((a,k)=>a==null?undefined:a[k],o);
  const ask=async x=>{for(let i=0;!window.tastyConflict&&i<40;i++)await new Promise(r=>setTimeout(r,500));return window.tastyConflict?window.tastyConflict(x):'mine'};
  /* → true when the page must be redrawn: what was stored differs from what this person saved */
  async function write(e){const {c,id}=e,big=c==='proofs'||c==='rcpimgs',row=()=>({updated_at:new Date().toISOString(),updated_by:user&&user.email});
    if(e.op==='del'){await send(sb.from('docs').delete().eq('col',c).eq('id',id));setLive(c,id);return}
    let data=e.data,base=e.base,merged=false;
    while(base){
      const r=await send(sb.from('docs').update({data,...row()}).eq('col',c).eq('id',id).eq('data->>updatedAt',String(base.updatedAt)).select('updated_at'));
      if(r.data&&r.data.length){setLive(c,id,data,INDEX?at(r.data[0]):0);return merged}
      /* someone else changed it since this person opened it (or an earlier try did arrive) */
      const q=await send(sb.from('docs').select('id,data,updated_by').eq('col',c).eq('id',id).range(0,0)),cur=q.data&&q.data[0];
      if(cur&&cur.data.updatedAt===data.updatedAt){setLive(c,id,cur.data);return merged}
      /* an earlier save of this same change did arrive, only its answer was lost */
      if(cur&&e.past.includes(cur.data.updatedAt)){base=cur.data;continue}
      if(cur&&cur.data.updatedAt===base.updatedAt)throw Object.assign(new Error(T('没有权限修改','no permission to change this')),{code:'42501'});
      if(!cur){const how=e.auto?'theirs':await ask({col:c,id,mine:data,theirs:null,keys:[]});if(how!=='mine'){setLive(c,id);return true}break}
      const m=merge(base,data,cur.data);
      if(m.keys.length){const how=e.auto||c==='checks'?(e.auto?'theirs':'mine'):await ask({col:c,id,mine:data,theirs:cur.data,keys:m.keys,by:cur.updated_by});if(how!=='mine')m.keys.forEach(k=>setPath(m.o,k,getPath(cur.data,k)))}
      else if(!e.auto&&c!=='checks')window.dispatchEvent(new CustomEvent('tasty-merged',{detail:{col:c,id,by:cur.updated_by}}));
      m.o.updatedAt=Math.max(Date.now(),(cur.data.updatedAt||0)+1);data=m.o;base=cur.data;merged=true;
      /* keep the merged version, so that a lost connection now does not ask twice */
      e.past.push(e.data.updatedAt,data.updatedAt);e.data=data;e.base=base;keep(e);remember(c,id,data)}
    await send(sb.from('docs').upsert({col:c,id,data,...row()}));setLive(c,id,data);return merged}
  let nextTry=0;
  function flush(now){if(!user)return;if(now)nextTry=0;if(Date.now()<nextTry)return;
    const busy=new Set(out.filter(e=>e.going).map(e=>e.c+'|'+e.id));
    for(const e of [...out]){const k=e.c+'|'+e.id;if(e.going||busy.has(k)||out.filter(x=>x.going).length>=6)continue;busy.add(k);e.going=true;
      write(e).then(show=>{drop(e);if(show)emit(e.c);e.res&&e.res();tell();flush()},x=>{e.going=false;
        if(x&&x.later){e.fails++;nextTry=Date.now()+12e3;
          /* a newer change of the same record is waiting behind this one: send only that */
          const n=out.find(y=>y!==e&&y.c===e.c&&y.id===e.id);if(n){n.base=n.base0=e.base0;n.past=[...e.past,...(e.data?[e.data.updatedAt]:[]),...n.past];n.fails=e.fails;const r0=n.res,j0=n.rej;n.res=()=>{e.res&&e.res();r0&&r0()};n.rej=z=>{e.rej&&e.rej(z);j0&&j0(z)};keep(n);drop(e)}
          tell();return}
        drop(e);tell();if(snaps[e.c])emit(e.c);if(e.rej)e.rej(x);else window.dispatchEvent(new CustomEvent('tasty-refused',{detail:x&&x.message}));flush()})}}
  window.addEventListener('online',()=>flush(true));
  ready.then(()=>{adopt();cacheTidy();setInterval(flush,5000);setInterval(adopt,60e3)});
  window.addEventListener('beforeunload',ev=>{if(out.some(e=>!e.safe)){ev.preventDefault();ev.returnValue=''}});
  const db={collection:c=>({
    doc:id=>({
      /* o.base = updatedAt of the version this person started from */
      set:(data,o)=>queue(c,id,'set',data,o),
      delete:()=>queue(c,id,'del'),
      get:async()=>{const w=out.filter(e=>e.c===c&&e.id===id).pop();if(w)return {exists:w.op==='set',data:()=>w.data};const {data,error}=await sb.from('docs').select('id,data').eq('col',c).eq('id',id).range(0,0);if(error)throw error;const d=data&&data[0]&&data[0].data;return {exists:!!d,data:()=>d}}}),
    onSnapshot:(cb,err)=>{const s=snaps[c]=snaps[c]||{map:{},ver:{},subs:[]};s.subs.push({cb,err});load(c).catch(e=>err&&err(e));listen();return()=>{s.subs=s.subs.filter(x=>x.cb!==cb)}}})};
  /* ---- AI via edge function ---- */
  /* phone photos can be several MB: scale to max 1800px JPEG before sending to the AI */
  const shrink=b=>new Promise(res=>{if(!b||!/^image\//.test(b.type||'')||b.size<900000)return res(b);const u=URL.createObjectURL(b),im=new Image();
    im.onload=()=>{const k=Math.min(1,1800/Math.max(im.width,im.height));const c=document.createElement('canvas');c.width=Math.round(im.width*k);c.height=Math.round(im.height*k);const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);g.drawImage(im,0,0,c.width,c.height);URL.revokeObjectURL(u);c.toBlob(x=>res(x||b),'image/jpeg',0.85)};
    im.onerror=()=>{URL.revokeObjectURL(u);res(b)};im.src=u});
  const toB64=b=>new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>{const u=String(r.result);res({mime:u.slice(5,u.indexOf(';')),data:u.slice(u.indexOf(',')+1)})};r.onerror=rej;r.readAsDataURL(b)});
  const parse=txt=>{txt=String(txt||'').trim().replace(/^```(?:json)?\s*/i,'').replace(/```\s*$/,'');try{return JSON.parse(txt)}catch(e){}
    const i=txt.search(/[\[{]/),j=Math.max(txt.lastIndexOf('}'),txt.lastIndexOf(']'));if(i>=0&&j>i)return JSON.parse(txt.slice(i,j+1));throw new Error('AI did not return JSON')};
  /* out of credit (or over the monthly limit): say so in plain words */
  const aiMsg=m=>/exceeded your current quota|insufficient_quota|credit balance is too low|billing/i.test(m)?T('AI 余额已用完，或达到用量上限，请管理员到 OpenAI 充值或检查上限。','The AI credit is used up or its usage limit is reached. Ask the admin to top up or check the limit at OpenAI.')+' ('+m+')':m;
  const sample={limits:async()=>({images:true}),json:async(prompt,opt)=>{const images=await Promise.all(((opt&&opt.images)||[]).map(async b=>toB64(await shrink(b))));
    const {data,error}=await track(sb.functions.invoke('ai',{body:{prompt,images}}));aiDone++;
    if(error){let m=error.message;try{const j=await error.context.json();m=j.error||m}catch(e){}throw new Error(aiMsg(m))}
    if(data&&data.error)throw new Error(aiMsg(data.error));return parse(data&&data.text)}};
  const downloads={save:async({filename,data})=>{const u=URL.createObjectURL(data instanceof Blob?data:new Blob([data]));const el=document.createElement('a');el.href=u;el.download=filename;document.body.appendChild(el);el.click();el.remove();setTimeout(()=>URL.revokeObjectURL(u),5000)}};
  window.TASTY_CLOUD_MODE=true;
  /* admin tools (Edge Function "admin"): Google Calendar sync and staff accounts */
  const callFn=fn=>async(action,body)=>{await ready;const {data,error}=await track(sb.functions.invoke(fn,{body:{...(body||{}),action}}));
    if(error){let m=error.message;try{const j=await error.context.json();m=j.error||m}catch(e){}const er=new Error(m);er.status=error.context&&error.context.status;throw er}
    if(data&&data.error)throw new Error(data.error);return data};
  const admin=callFn('admin');
  /* payment e-mails (Edge Function "mail"): connect Gmail, check now; the full copy of one e-mail is loaded only when opened */
  const gmail=callFn('mail');
  /* daily copy to Google Drive (Edge Function "backup") */
  const drive=callFn('backup');
  const mail=async id=>{await ready;const {data,error}=await sb.from('mail_store').select('data').eq('id',id).range(0,0);if(error)throw error;return data&&data[0]?data[0].data:null};
  /* database size in bytes, admins only (supabase/update-2026-12-db-usage.sql) */
  const usage=async()=>{const {data,error}=await sb.rpc('db_usage');if(error)throw new Error(error.code==='PGRST202'?'nosql':error.message||'error');return data};
  /* old data files, main account only (supabase/update-2026-12-archive.sql) */
  const arc=async(fn,args)=>{await ready;const {data,error}=await sb.rpc('archive_'+fn,args);if(error)throw new Error(error.code==='PGRST202'?'nosql':error.message||'error');return data};
  const archive={index:()=>arc('index'),get:refs=>arc('get',{refs}),clear:items=>arc('clear',{items}),tidy:()=>arc('tidy')};
  /* {user id: time of last use}, main account only */
  const seen=async()=>{const {data,error}=await sb.rpc('seen_list');if(error)throw new Error(error.message||'error');return data||{}};
  /* earlier versions and deleted records (admins) */
  const lg=async(f,a)=>{const {data,error}=await track(sb.rpc(f,a));if(error)throw new Error(error.code==='PGRST202'?'nosql':error.message||'error');return data};
  const history={list:(c,i)=>lg('log_list',{c,i}),trash:()=>lg('log_trash'),restore:k=>lg('log_restore',{k})};
  /* may this account use staff management? asked from the database (supabase/update-2026-12-hr.sql), which also enforces it */
  const hr=async()=>{const {data,error}=await sb.rpc('hr_ok');if(error)throw new Error(error.code==='PGRST202'?'nosql':error.message||'error');return data===true};
  window.tastyCloud={hr,history,drive,pending:()=>running>0||out.some(e=>!e.safe),waiting,retry:()=>flush(true),aiCount:()=>aiDone,admin,archive,seen,usage,gmail,mail,email:()=>user&&user.email,name:()=>(user&&user.user_metadata&&user.user_metadata.name)||'',role:()=>role,owner:()=>owner,ownerErr:()=>ownerErr,signOut:()=>sb.auth.signOut({scope:'local'}),changePassword:async p=>{const {error}=await sb.auth.updateUser({password:p});if(error)throw error}};
  window.claude={use:async n=>n==='downloads'?downloads:n==='sample'?sample:n==='db'?(await ready,db):null};
})();
