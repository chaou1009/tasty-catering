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
  sb.auth.onAuthStateChange((ev,session)=>{if(ev==='SIGNED_OUT'){try{localStorage.removeItem('tasty-catering-v1')}catch(e){}location.reload()}});
  /* requests still running, and AI answers received: the page does not update itself over them */
  let running=0,aiDone=0;const track=async p=>{running++;try{return await p}finally{running--}};
  /* ---- db adapter (same surface the app uses from the Claude runtime) ---- */
  const snaps={};// col -> {map, subs:[{cb,err}]}
  const emit=c=>{const s=snaps[c];if(!s)return;const docs=Object.entries(s.map).map(([id,d])=>({id,data:()=>d}));s.subs.forEach(x=>{try{x.cb({docs})}catch(e){console.error(e)}})};
  async function load(c){const s=snaps[c];const map={};for(let from=0;;from+=1000){const {data,error}=await sb.from('docs').select('id,data').eq('col',c).range(from,from+999);if(error)throw error;data.forEach(r=>map[r.id]=r.data);if(data.length<1000)break}s.map=map;emit(c)}
  let channel=null;
  function listen(){if(channel)return;channel=sb.channel('docs-all').on('postgres_changes',{event:'*',schema:'public',table:'docs'},p=>{
      const r=p.eventType==='DELETE'?p.old:p.new;const s=r&&snaps[r.col];if(!s)return;
      if(p.eventType==='DELETE')delete s.map[r.id];else s.map[r.id]=r.data;emit(r.col);
      /* the main account changed who may see payment e-mails: ask the database again */
      if(r.col==='settings'&&r.id==='pmshare'&&snaps.paymail)load('paymail').catch(()=>{})})
    .subscribe(st=>{if(st==='SUBSCRIBED')Object.keys(snaps).forEach(c=>load(c).catch(()=>{}))})}
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')Object.keys(snaps).forEach(c=>load(c).catch(()=>{}))});
  const db={collection:c=>({
    doc:id=>({
      set:async data=>{const {error}=await track(sb.from('docs').upsert({col:c,id,data,updated_at:new Date().toISOString(),updated_by:user&&user.email}));if(error)throw error},
      delete:async()=>{const {error}=await track(sb.from('docs').delete().eq('col',c).eq('id',id));if(error)throw error},
      get:async()=>{const {data,error}=await sb.from('docs').select('id,data').eq('col',c).eq('id',id).range(0,0);if(error)throw error;const d=data&&data[0]&&data[0].data;return {exists:!!d,data:()=>d}}}),
    onSnapshot:(cb,err)=>{const s=snaps[c]=snaps[c]||{map:{},subs:[]};s.subs.push({cb,err});load(c).catch(e=>err&&err(e));listen();return()=>{s.subs=s.subs.filter(x=>x.cb!==cb)}}})};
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
  window.tastyCloud={history,pending:()=>running>0,aiCount:()=>aiDone,admin,archive,seen,usage,gmail,mail,email:()=>user&&user.email,name:()=>(user&&user.user_metadata&&user.user_metadata.name)||'',role:()=>role,owner:()=>owner,ownerErr:()=>ownerErr,signOut:()=>sb.auth.signOut({scope:'local'}),changePassword:async p=>{const {error}=await sb.auth.updateUser({password:p});if(error)throw error}};
  window.claude={use:async n=>n==='downloads'?downloads:n==='sample'?sample:n==='db'?(await ready,db):null};
})();
