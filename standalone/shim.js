/* Standalone runtime for Tasty Catering.
   Replaces the Claude artifact runtime (window.claude) so the app runs on any web host:
   - data: the app's built-in local mode (localStorage in this browser; use Export/Import backup to move it)
   - downloads: normal browser downloads
   - AI: your own API key for OpenAI, Google Gemini or Anthropic Claude, called straight from the browser */
window.TASTY_STANDALONE=true;
(function(){
  const KEY='tasty-ai';
  const providers={
    openai:{label:'OpenAI (ChatGPT)',model:'gpt-6-luna'},
    gemini:{label:'Google Gemini',model:'gemini-3.6-flash'},
    anthropic:{label:'Anthropic Claude',model:'claude-sonnet-5-5'}
  };
  const get=()=>{let a={};try{a=JSON.parse(localStorage.getItem(KEY)||'{}')}catch(e){}if(!providers[a.provider])a.provider='openai';return a};
  const set=a=>{try{localStorage.setItem(KEY,JSON.stringify(a))}catch(e){}};
  /* phone photos can be several MB: scale to max 1800px JPEG before sending to the AI */
  const shrink=b=>new Promise(res=>{if(!b||!/^image\//.test(b.type||'')||b.size<900000)return res(b);const u=URL.createObjectURL(b),im=new Image();
    im.onload=()=>{const k=Math.min(1,1800/Math.max(im.width,im.height));const c=document.createElement('canvas');c.width=Math.round(im.width*k);c.height=Math.round(im.height*k);const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);g.drawImage(im,0,0,c.width,c.height);URL.revokeObjectURL(u);c.toBlob(x=>res(x||b),'image/jpeg',0.85)};
    im.onerror=()=>{URL.revokeObjectURL(u);res(b)};im.src=u});
  const toB64=b=>new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>{const u=String(r.result);res({mime:u.slice(5,u.indexOf(';')),data:u.slice(u.indexOf(',')+1),url:u})};r.onerror=rej;r.readAsDataURL(b)});
  const parse=txt=>{txt=String(txt||'').trim().replace(/^```(?:json)?\s*/i,'').replace(/```\s*$/,'');try{return JSON.parse(txt)}catch(e){}
    const i=txt.search(/[\[{]/),j=Math.max(txt.lastIndexOf('}'),txt.lastIndexOf(']'));if(i>=0&&j>i)return JSON.parse(txt.slice(i,j+1));throw new Error('AI did not return JSON')};
  const SYS='Reply with one valid JSON value only. No markdown, no commentary.';
  async function call(prompt,images){const a=get();if(!a.key)throw new Error('No API key');const p=a.provider,model=a.model||providers[p].model;
    const imgs=await Promise.all((images||[]).map(async b=>toB64(await shrink(b))));let r,j;
    if(p==='openai'){
      r=await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+a.key},
        body:JSON.stringify({model,response_format:{type:'json_object'},messages:[{role:'system',content:SYS},{role:'user',content:[{type:'text',text:prompt+'\n\nReturn JSON.'},...imgs.map(i=>({type:'image_url',image_url:{url:i.url}}))]}]})});
      j=await r.json();if(!r.ok)throw new Error(j.error?.message||r.status);return j.choices[0].message.content}
    if(p==='gemini'){
      r=await fetch('https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(model)+':generateContent',{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':a.key},
        body:JSON.stringify({systemInstruction:{parts:[{text:SYS}]},contents:[{role:'user',parts:[...imgs.map(i=>({inline_data:{mime_type:i.mime,data:i.data}})),{text:prompt}]}],generationConfig:{responseMimeType:'application/json'}})});
      j=await r.json();if(!r.ok)throw new Error(j.error?.message||r.status);return (j.candidates?.[0]?.content?.parts||[]).map(x=>x.text||'').join('')}
    r=await fetch('https://api.anthropic.com/v1/messages',{method:'POST',headers:{'Content-Type':'application/json','x-api-key':a.key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'},
      body:JSON.stringify({model,max_tokens:8000,system:SYS,messages:[{role:'user',content:[...imgs.map(i=>({type:'image',source:{type:'base64',media_type:i.mime,data:i.data}})),{type:'text',text:prompt}]}]})});
    j=await r.json();if(!r.ok)throw new Error(j.error?.message||r.status);return (j.content||[]).filter(x=>x.type==='text').map(x=>x.text).join('')}
  const json=async(prompt,opt)=>parse(await call(prompt,(opt&&opt.images)||[]));
  window.tastyAI={providers,get,set,json};
  const downloads={save:async({filename,data})=>{const u=URL.createObjectURL(data instanceof Blob?data:new Blob([data]));const el=document.createElement('a');el.href=u;el.download=filename;document.body.appendChild(el);el.click();el.remove();setTimeout(()=>URL.revokeObjectURL(u),5000)}};
  window.claude={use:async n=>n==='downloads'?downloads:n==='sample'?(get().key?{json,limits:async()=>({images:true})}:null):null};
})();
