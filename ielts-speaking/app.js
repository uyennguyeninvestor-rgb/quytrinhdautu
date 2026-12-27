{
const $=i=>document.getElementById(i),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0'),day=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`,words=s=>(s.match(/[\p{L}\p{N}'’-]+/gu)||[]).length;
const DAY=864e5,mmss=s=>`${Math.floor(s/60)}:${pad(s%60)}`;
let sample,tts,dict,store,recs=new Map(),chat=null,busy=false,ctl=null,timer=null;

/* ---------- Cài đặt ---------- */
const SET=['lvl','voice','rate','auto'];
let saved={};try{saved=JSON.parse(localStorage.getItem('ielts-set')||'{}')}catch{}
const def={lvl:'6',voice:'',rate:'1',auto:'1'};
for(const k of SET){$(k).value=saved[k]??def[k];$(k).onchange=()=>{try{localStorage.setItem('ielts-set',JSON.stringify(Object.fromEntries(SET.map(x=>[x,$(x).value]))))}catch{}}}

/* ---------- Giọng đọc: Claude, không có thì dùng giọng của trình duyệt ---------- */
function speak(text,rate){
  text=text.slice(0,1900);const r=rate||+$('rate').value;
  if(tts){const o={rate:r,language:'en'};if($('voice').value)o.voice=$('voice').value;return tts.speak(text,o).catch(e=>{if(e?.code==='not_granted'){tts=null;return speak(text,rate)}if(e?.code==='rate_limited')live('Giọng đọc đang bận, thử lại sau ít phút.')})}
  if(!window.speechSynthesis)return Promise.resolve();
  speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(text);u.lang='en-GB';u.rate=r;
  const v=speechSynthesis.getVoices().find(v=>/^en[-_]GB/i.test(v.lang))||speechSynthesis.getVoices().find(v=>/^en/i.test(v.lang));if(v)u.voice=v;
  speechSynthesis.speak(u);return Promise.resolve();
}
function hush(){try{tts?.stop()}catch{}window.speechSynthesis?.cancel()}

/* ---------- Micro ---------- */
let sink=null,hearing=false,startAt=0,quiet=0;
const live=t=>{$('live').textContent=t};
function micOn(s){
  hush();sink=s;
  dict.start({language:'en'}).catch(e=>{
    if(e?.code==='stopped')return;
    const m={not_granted:'Micro đang bị tắt cho trang này. Hãy bật lại trong mục quyền của trang, hoặc gõ câu trả lời.',dismissed:'Chưa được phép dùng micro. Bấm lại để cho phép.',rate_limited:'Micro đang bận, chờ một chút rồi bấm lại.',unavailable:'Micro của app không dùng được ở đây. Hãy gõ câu trả lời.'}[e?.code]||'Micro gặp lỗi. Bấm lại để thử.';
    s.err?.(m);if(e?.code==='unavailable'){dict=null;caps()}});
}
function wireMic(){
  dict.onPartial(({text})=>{clearTimeout(quiet);sink?.partial?.(text);if(!text)sink?.pause?.()});
  dict.onFinal(({text})=>{sink?.final?.(text)});
  dict.onState(({state,reason})=>{
    hearing=state==='listening';if(hearing)startAt=Date.now();
    if(state==='idle'){clearTimeout(quiet);if(startAt){sink?.secs?.((Date.now()-startAt)/1000);startAt=0}}
    sink?.state?.(state,reason)});
}
const talk={
  partial:t=>live(t),
  final:t=>{const x=$('txt');x.value=x.value?x.value+t:t.trimStart();x.scrollTop=1e6;talk.pause()},
  pause(){clearTimeout(quiet);if($('auto').value==='1'&&chat?.phase!=='p2talk'&&$('txt').value.trim())quiet=setTimeout(()=>{if(hearing)submit()},4000)},
  secs:s=>{if(chat)chat.secs+=s},
  state:s=>{$('mic').classList.toggle('on',s==='listening');$('mic').setAttribute('aria-label',s==='idle'?'Bấm để nói':'Bấm để gửi');live({starting:'Đang mở micro…',listening:'Đang nghe. Bấm micro lần nữa để gửi.',finishing:'Đang ghi nốt…',idle:''}[s]||'')},
  err:live
};
$('mic').onclick=()=>{
  if(!dict){live('Micro của app chưa dùng được ở đây. Chạm ô nhập và dùng micro trên bàn phím, hoặc gõ.');$('txt').focus();return}
  if(dict.active())return submit();
  if(busy){live('Chờ câu trả lời một chút nhé.');return}
  micOn(talk);
};

/* ---------- Hỏi Claude ---------- */
const errText=e=>e?.code==='not_granted'?'Trang chưa được phép hỏi Claude. Hãy cho phép khi được hỏi.':e?.code==='rate_limited'?'Đã chạm giới hạn sử dụng. Chờ ít phút rồi thử lại.':'Chưa nhận được trả lời. Hãy thử lại.';
const asJSON=s=>{const a=s.indexOf('{'),b=s.lastIndexOf('}');return JSON.parse(s.slice(a,b+1))};
async function ask(input,o={}){if(!sample){caps();throw{code:'unavailable'}}return sample(input,{cache:false,...o})}

function rules(){
  const T=chat.topic,past=all('fix').slice(0,8).map(f=>`"${f.wrong}" -> "${f.right}"`).join('; '),due=all('phrase').slice(0,8).map(p=>p.en).join('; ');
  if(chat.mode==='exam')return `You are an IELTS Speaking examiner in a mock test with a Vietnamese adult. Stay neutral, polite and brief. Ask exactly ONE question per turn, never correct, teach or praise. Spoken English only, no markdown. The candidate's words come from speech-to-text, so ignore punctuation and odd transcriptions. Theme of the test: ${T.t}. Part 1 ideas: ${T.p1.join(' ')} Part 2 card: ${T.cue}. Part 3 ideas: ${T.p3.join(' ')}`;
  return `You are Maya, a warm, witty native English speaker and an expert IELTS Speaking coach, chatting out loud with a Vietnamese adult who is aiming for a band 9 and is currently around band ${$('lvl').value}.
Talk like a real friend, not a textbook: contractions, natural fillers now and then, short reactions to what they actually said, a small opinion or story of your own as Maya, then ONE open question. 2 to 4 short sentences, slightly above their level. If they ask, say plainly that you are an AI.
Topic: ${T.t}.${T.p1?' Possible angles: '+T.p1.concat(T.p3).join(' '):''}${T.ph?' Phrases they studied today; use one yourself sometimes and nudge them to use them: '+T.ph.map(p=>p[0]).join('; ')+'.':''}
${past?'Mistakes they have made before; watch for them: '+past+'.':''} ${due?'Phrases in their notebook to recycle naturally: '+due+'.':''}
If an answer is very short, push them to extend it with a reason or example. If they speak Vietnamese or are stuck, give them the English sentence and ask them to say it. Move from personal questions to abstract Part 3 style ones as the chat goes on.
Their words come from speech-to-text: ignore punctuation, capitals and obvious mis-hearings. Never invent a mistake.`;
}
const FMT=`\n\n(Format reminder: first ONLY the words you say aloud, plain English, no markdown. Then a line with ===. Then JSON: {"fixes":[{"wrong":"their words","right":"correction","why":"lý do ngắn bằng tiếng Việt"}],"upgrade":"their last answer rewritten as a band 9 speaker would say it, same ideas, similar length, spoken style","phrase":{"en":"one useful expression from the upgrade","vi":"nghĩa tiếng Việt"}}. At most 2 fixes, real errors only, [] if none.)`;
const pc=l=>chat.log.filter(m=>m.who==='me'&&m.phase===l).length;
function cueFor(){
  if(chat.mode!=='exam')return FMT;
  if(chat.phase==='p1')return `\n\n(Part 1, question ${pc('p1')+1} of 5. Ask the next short question; react to the answer only by choosing what to ask. Say only the question.)`;
  return `\n\n(Part 3, question ${pc('p3')+1} of 4. Ask one abstract discussion question linked to the topic or to the last answer. Say only the question.)`;
}
async function reply(first){
  if(busy)return;busy=true;const C=chat;ctl=new AbortController();
  const hist=C.log.map(m=>({role:m.who==='ai'?'assistant':'user',content:m.text}));let h=hist.slice(-24);
  while(h.length&&h[0].role!=='assistant')h.shift();
  if(!h.length&&hist.length)h=hist.slice(-1);
  const msgs=[{role:'user',content:rules()+'\n\n'+(C.mode==='exam'?'Begin the test.':'Greet them in one line and start the conversation.')},...h];
  const out=[];for(const m of msgs){const l=out.at(-1);if(l&&l.role===m.role)l.content+='\n\n'+m.content;else out.push({...m})}
  if(out.at(-1).role==='assistant')out.push({role:'user',content:'(Please continue.)'});
  out.at(-1).content+=first&&C.mode!=='exam'?'\n\n(Say only your spoken words. No JSON this time.)':cueFor();
  const m={who:'ai',text:'',phase:C.phase},el=bubble(m);el.querySelector('p').textContent='…';let spoken=false;
  try{
    const cut=t=>t.split(/\n\s*={3,}/)[0].trim();
    const r=await ask(out,{signal:ctl.signal,onText:({text})=>{if(C!==chat)return;el.querySelector('p').textContent=cut(text)||'…';down();
      if(!spoken&&/\n\s*={3,}/.test(text)){spoken=true;speak(cut(text))}}});
    if(C!==chat)return;
    m.text=cut(r.text);if(!m.text)throw{};el.querySelector('p').textContent=m.text;C.log.push(m);
    if(!spoken)speak(m.text);
    const tail=r.text.split(/\n\s*={3,}/)[1];
    if(tail&&C.mode!=='exam'){try{const n=asJSON(tail),me=C.log.findLast(x=>x.who==='me');if(me){me.note={fixes:(Array.isArray(n.fixes)?n.fixes:[]).filter(f=>f?.wrong&&f?.right).slice(0,2),upgrade:typeof n.upgrade==='string'?n.upgrade:'',phrase:n.phrase?.en?n.phrase:null};
      note(me.note,el);for(const f of me.note.fixes)put({k:'fix',wrong:String(f.wrong),right:String(f.right),why:String(f.why||''),at:Date.now()})}}catch{}}
    snap();
  }catch(e){if(C===chat){el.remove();retry(errText(e),()=>reply(first))}}
  finally{if(C===chat)busy=false;down()}
}
function retry(t,fn){const d=document.createElement('div');d.className='note';d.innerHTML=`<p>${esc(t)}</p><button class="small">Thử lại</button>`;d.querySelector('button').onclick=()=>{d.remove();fn()};$('log').append(d);down()}
const down=()=>{if(!$('chat').hidden)scrollTo({top:document.documentElement.scrollHeight})};
function bubble(m){
  const d=document.createElement('div');d.className='m '+m.who;d.lang='en';d.innerHTML='<p></p>';d.firstChild.textContent=m.text;
  if(m.who==='ai'){d.insertAdjacentHTML('beforeend','<div class="row"><button class="small">Nghe lại</button><button class="small">Dịch</button></div>');
    const [a,b]=d.querySelectorAll('button');a.onclick=()=>speak(d.firstChild.textContent);
    b.onclick=async()=>{b.disabled=true;try{const r=await ask(`Translate into natural Vietnamese. Output only the translation:\n${m.text}`,{cache:true});const p=document.createElement('p');p.className='vi';p.lang='vi';p.textContent=r.text;d.append(p);b.remove()}catch(e){b.disabled=false;live(errText(e))}}}
  $('log').append(d);return d;
}
function note(n,before){
  if(!n||!(n.fixes.length||n.upgrade))return;
  const d=document.createElement('div');d.className='note';
  d.innerHTML=n.fixes.map(f=>`<p><s lang="en">${esc(f.wrong)}</s> → <b lang="en">${esc(f.right)}</b><br><span class="mut">${esc(f.why)}</span></p>`).join('')+(n.upgrade?`<details><summary>Nói như band 9</summary><p lang="en" style="margin-top:8px">${esc(n.upgrade)}</p><div class="row"><button class="small u1">Nghe</button><button class="small u2">Nhại lại</button></div></details>`:'')+(n.phrase?`<p style="margin-top:8px"><b lang="en">${esc(n.phrase.en)}</b>: ${esc(n.phrase.vi)} <button class="small u3">Lưu</button></p>`:'');
  d.querySelector('.u1')?.addEventListener('click',()=>speak(n.upgrade));d.querySelector('.u2')?.addEventListener('click',()=>shadow(n.upgrade));
  const s=d.querySelector('.u3');s?.addEventListener('click',()=>{keep(n.phrase.en,n.phrase.vi,'');s.textContent='Đã lưu';s.disabled=true});
  before?$('log').insertBefore(d,before):$('log').append(d);
}
let sending=false;
async function submit(){
  if(!chat||busy||sending)return;sending=true;clearTimeout(quiet);
  try{if(dict?.active())await dict.stop()}catch{}
  sending=false;
  const x=$('txt'),t=x.value.trim();if(!t){live('Chưa nghe được gì. Bấm micro và nói lại nhé.');return}
  x.value='';const m={who:'me',text:t,phase:chat.phase};chat.log.push(m);chat.words+=words(t);bubble(m);down();saveSes();snap();
  if(chat.mode==='exam'){
    if(chat.phase==='p1'&&pc('p1')>=5)return prep();
    if(chat.phase==='p2talk'){clearInterval(timer);$('p2').hidden=true;chat.phase='p3';snap();return reply()}
    if(chat.phase==='p3'&&pc('p3')>=4)return report();
  }
  reply();
}
$('send').onclick=submit;
$('txt').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();submit()}};
$('help').onclick=async()=>{
  const q=chat?.log.findLast(m=>m.who==='ai');if(!q)return;$('help').disabled=true;live('Đang tìm ý…');
  try{const r=await ask(`An IELTS learner (band ${$('lvl').value}) is stuck on this question: "${q.text}". In Vietnamese, give 3 short idea bullets starting with "- ", then one English sentence starter. Plain text, under 70 words.`);
    const d=document.createElement('div');d.className='note';d.innerHTML='<p style="white-space:pre-wrap"></p>';d.firstChild.textContent=r.text;$('log').append(d);live('');down()}catch(e){live(errText(e))}
  $('help').disabled=false;
};

/* ---------- Buổi nói ---------- */
function start(topic,mode='talk'){
  ctl?.abort();clearInterval(timer);busy=false;
  chat={id:'s'+Date.now(),at:Date.now(),mode,topic,phase:mode==='exam'?'p1':'talk',log:[],words:0,secs:0};
  location.hash='noi';paint();reply(true);
}
function paint(){
  $('setup').hidden=!!chat;$('chat').hidden=!chat;$('log').textContent='';$('rep').textContent='';$('p2').hidden=true;$('log').hidden=false;$('dock').hidden=false;live('');if(!chat)return;
  $('cT').textContent=(chat.mode==='exam'?'Thi thử: ':'')+chat.topic.t;$('help').hidden=chat.mode==='exam';$('end').hidden=chat.done;
  for(const m of chat.log){bubble(m);if(m.note)note(m.note)}
  if(chat.phase==='prep')prep(true);if(chat.phase==='p2talk')long();
  if(chat.done)showRep(chat.report);
}
function prep(){
  chat.phase='prep';snap();$('dock').hidden=true;const T=chat.topic,b=$('p2');b.hidden=false;let s=60;
  b.innerHTML=cue(T)+`<div class="row" style="margin-bottom:12px"><span class="clock">1:00</span><button class="go">Nói luôn</button></div><textarea id="notes" aria-label="Ghi chú" placeholder="Ghi nhanh từ khóa, không viết cả câu"></textarea>`;
  $('log').hidden=true;scrollTo(0,0);speak("Now I'm going to give you a topic, and I'd like you to talk about it for one to two minutes. You have one minute to prepare.");
  clearInterval(timer);timer=setInterval(()=>{b.querySelector('.clock').textContent=mmss(Math.max(0,--s));if(s<=0)long()},1000);
  b.querySelector('.go').onclick=()=>long(true);
}
const cue=T=>`<div class="cue" lang="en"><h3>${esc(T.cue)}</h3>You should say:<ul>${T.b.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></div>`;
function long(click){
  clearInterval(timer);hush();const n=$('notes')?.value||'';chat.phase='p2talk';snap();const b=$('p2');b.hidden=false;$('dock').hidden=false;$('log').hidden=false;
  b.innerHTML=cue(chat.topic)+(n?`<p style="white-space:pre-wrap">${esc(n)}</p>`:'')+`<p><span class="clock">2:00</span></p>`;scrollTo(0,0);
  let s=120;live('Bấm micro rồi nói liền 1 đến 2 phút. Xong thì bấm lần nữa.');
  timer=setInterval(()=>{if(dict&&!hearing&&s===120)return;b.querySelector('.clock').textContent=mmss(Math.max(0,--s));if(s<=0){clearInterval(timer);if($('txt').value.trim()||hearing)submit()}},1000);
  if(click===true&&dict)micOn(talk);
}
$('end').onclick=()=>{if(!chat.log.some(m=>m.who==='me')){live('Hãy trả lời ít nhất một câu rồi kết thúc.');return}report()};
$('quit').onclick=()=>{ctl?.abort();clearInterval(timer);hush();if(dict?.active())dict.stop().catch(()=>{});chat=null;busy=false;$('txt').value='';$('log').hidden=false;snap();paint()};
async function report(){
  if(sending)return;ctl?.abort();clearInterval(timer);hush();try{if(dict?.active())await dict.stop()}catch{}
  const C=chat;if(!C)return;busy=true;$('dock').hidden=true;$('p2').hidden=true;$('log').hidden=false;$('end').hidden=true;$('rep').innerHTML='<p>Đang chấm bài…</p>';down();
  const tr=C.log.map(m=>(m.who==='ai'?'Examiner: ':'Learner: ')+m.text).join('\n');
  try{
    const r=await ask(`You are a strict, experienced IELTS Speaking examiner. Assess ONLY the Learner in this transcript using the public band descriptors. It came from speech-to-text or typing, so ignore punctuation and do NOT judge pronunciation. Do not flatter; a short transcript limits the evidence, so say so. Use half bands.\n\n${tr}\n\nReturn only JSON, notes in Vietnamese addressed to "chị", quotes in English:\n{"fluency":{"band":6,"note":""},"lexical":{"band":6,"note":""},"grammar":{"band":6,"note":""},"good":["",""],"fix":[{"wrong":"exact words","right":"","why":""}],"next":["one concrete exercise","another"],"model":"her weakest answer rewritten at band 9, 60-110 words"}\nUp to 5 items in fix.`);
    const v=asJSON(r.text);if(!(+v.fluency?.band&&+v.lexical?.band&&+v.grammar?.band))throw{};if(C!==chat)return;
    C.report=v;C.done=true;saveSes();snap();for(const f of (v.fix||[]).slice(0,5))if(f?.wrong&&f?.right&&![...recs.values()].some(x=>x.k==='fix'&&x.wrong===f.wrong))put({k:'fix',wrong:String(f.wrong),right:String(f.right),why:String(f.why||''),at:Date.now()});
    showRep(v);
  }catch(e){if(C===chat){$('rep').innerHTML=`<p>${esc(errText(e))}</p><button id="again">Chấm lại</button>`;$('again').onclick=report}}
  finally{if(C===chat)busy=false}
}
const CR=[['fluency','Trôi chảy, mạch lạc'],['lexical','Từ vựng'],['grammar','Ngữ pháp']],arr=x=>Array.isArray(x)?x:[];
const avg=v=>Math.round(CR.reduce((a,[k])=>a+ +v[k].band,0)/3*2)/2;
function repHTML(v,w,s){
  const wpm=s>20?Math.round(w/s*60):0;
  return `<div class="nums"><div><b>${avg(v)}</b>ước tính, chưa tính phát âm</div>${wpm?`<div><b>${wpm}</b>từ mỗi phút khi bật micro</div>`:''}</div>`+CR.map(([k,l])=>`<div class="bar"><b>${l}</b><span><i style="width:${Math.min(9,+v[k].band)/9*100}%"></i></span><b>${esc(v[k].band)}</b></div><p class="mut">${esc(v[k].note)}</p>`).join('')+
  `<h3>Điểm tốt</h3><ul>${arr(v.good).map(x=>`<li>${esc(x)}</li>`).join('')}</ul><h3>Sửa trước tiên</h3><ul>${arr(v.fix).map(f=>`<li><s lang="en">${esc(f?.wrong)}</s> → <b lang="en">${esc(f?.right)}</b><br><span class="mut">${esc(f?.why)}</span></li>`).join('')}</ul><h3>Bài tập tiếp theo</h3><ul>${arr(v.next).map(x=>`<li>${esc(x)}</li>`).join('')}</ul>${v.model?`<h3>Câu trả lời viết lại theo hướng band 9</h3><p lang="en">${esc(v.model)}</p>`:''}<p class="mut">Claude ước tính từ bản chữ, không thay cho giám khảo. App không chấm được phát âm; mục Nhại lại chỉ cho biết máy có nghe ra từng từ hay không.</p>`;
}
function showRep(v){
  $('dock').hidden=true;$('end').hidden=true;$('rep').innerHTML='<h2 style="margin-top:12px">Nhận xét buổi học</h2>'+repHTML(v,chat.words,chat.secs)+'<div class="row"><button class="go">Buổi mới</button>'+(v.model?'<button>Nhại câu mẫu</button>':'')+'</div>';
  const b=$('rep').querySelectorAll('button');b[0].onclick=$('quit').onclick;if(b[1])b[1].onclick=()=>shadow(String(v.model));$('rep').scrollIntoView();
}

/* ---------- Nhại lại ---------- */
let shText='',shHeard='';
const norm=s=>s.toLowerCase().replace(/[’]/g,"'").replace(/[^a-z0-9' ]+/g,' ').split(/\s+/).filter(Boolean);
function match(a,b){const n=a.length,m=b.length,d=Array.from({length:n+1},()=>new Uint16Array(m+1));for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)d[i][j]=a[i]===b[j]?d[i+1][j+1]+1:Math.max(d[i+1][j],d[i][j+1]);const ok=Array(n).fill(false);let i=0,j=0;while(i<n&&j<m){if(a[i]===b[j]){ok[i++]=true;j++}else if(d[i+1][j]>=d[i][j+1])i++;else j++}return ok}
function shadow(t){hush();if(dict?.active())dict.stop().catch(()=>{});shText=t;$('shT').textContent=t;$('shR').textContent='';$('shM').hidden=!dict;if(!dict)$('shR').textContent='Ở đây chưa dùng được micro, hãy nghe rồi đọc to theo.';$('sh').showModal();speak(t)}
const shSink={partial:t=>{$('shR').textContent=t},final:t=>{shHeard+=t},err:t=>{$('shR').textContent=t},state(s){$('shM').textContent=s==='idle'?'Đọc lại':s==='listening'?'Xong':'Chờ…';if(s==='listening')$('shR').textContent='Đang nghe…';if(s==='idle'&&shHeard.trim())grade()}};
function grade(){
  const toks=shText.split(/(\s+)/),flat=[];toks.forEach((t,i)=>norm(t).forEach(w=>flat.push([w,i])));const ok=match(flat.map(x=>x[0]),norm(shHeard)),bad=new Set(flat.filter((_,i)=>!ok[i]).map(x=>x[1])),good=new Set(flat.map(x=>x[1]));
  $('shT').innerHTML=toks.map((t,i)=>good.has(i)?`<span class="${bad.has(i)?'n':'y'}">${esc(t)}</span>`:esc(t)).join('');
  const p=Math.round(ok.filter(Boolean).length/Math.max(1,ok.length)*100);$('shR').textContent=`Máy nghe ra ${p}% số từ. `+(p>=95?'Rất rõ. Thử nhanh hơn, giữ ngữ điệu.':p>=75?'Khá rõ. Đọc lại, chú ý những từ gạch chân.':'Nghe bản chậm rồi thử lại từng đoạn ngắn.');shHeard='';
}
$('shL').onclick=()=>speak(shText);$('shSl').onclick=()=>speak(shText,.7);
$('shM').onclick=()=>{if(dict.active())dict.stop().catch(()=>{});else{shHeard='';micOn(shSink)}};
$('shX').onclick=()=>$('sh').close();$('sh').onclose=()=>{hush();shHeard='';if(dict?.active())dict.stop().catch(()=>{})};

/* ---------- Dữ liệu riêng của người học ---------- */
let q=Promise.resolve(),n=0;
const all=k=>[...recs.values()].filter(r=>r.k===k).sort((a,b)=>b.at-a.at);
function put(r){r={...r,id:r.id||r.k+Date.now()+'-'+n++};recs.set(r.id,r);book();if(store){const {id,...x}=r;const body=JSON.parse(JSON.stringify(x));q=q.then(()=>store.db.doc(store.path+'/'+id).set(body)).catch(()=>saveBad())}}
function del(id){recs.delete(id);book();if(store)q=q.then(()=>store.db.doc(store.path+'/'+id).delete()).catch(()=>saveBad())}
const saveBad=()=>live('Chưa lưu được dữ liệu buổi này.');
function saveSes(){const C=chat;put({k:'ses',id:C.id,at:C.at,date:day(new Date(C.at)),mode:C.mode,topic:C.topic.t,words:C.words,secs:Math.round(C.secs),report:C.report||null})}
function keep(en,vi,ex){en=String(en);if(all('phrase').some(p=>p.en===en))return;put({k:'phrase',en,vi:String(vi||''),ex:String(ex||''),at:Date.now(),box:0,due:Date.now()})}
const GAP=[1,3,7,14,30];let shown=false;
function book(){
  const ps=all('phrase'),due=ps.filter(p=>p.due<=Date.now()).sort((a,b)=>a.due-b.due),c=due[0];
  $('rev').innerHTML=c?`<div class="card"><span class="mut">${due.length} cụm cần ôn</span><b>${esc(c.vi)}</b>${shown?`<b lang="en">${esc(c.en)}</b><p lang="en">${esc(c.ex)}</p><div class="row"><button data-r="0">Chưa nhớ</button><button class="go" data-r="1">Nhớ rồi</button></div>`:'<div class="row"><button class="go" data-r="s">Nói to rồi lật thẻ</button></div>'}</div>`:ps.length?'<p>Hôm nay đã ôn xong.</p>':'<p>Chưa có cụm từ nào. Bấm Lưu ở mục Hôm nay hoặc trong lúc nói chuyện.</p>';
  $('rev').onclick=e=>{const r=e.target.dataset.r;if(!r||!c)return;if(r==='s'){shown=true;speak(c.en);book()}else{shown=false;const b=r==='1'?Math.min(4,c.box+1):0;put({...c,box:b,due:Date.now()+(r==='1'?GAP[c.box]*DAY:6e5)})}};
  $('phL').innerHTML=ps.map(p=>`<div class="ph"><div><b lang="en">${esc(p.en)}</b><p>${esc(p.vi)}</p></div><div class="row"><button class="small" data-a="l" data-i="${esc(p.id)}">Nghe</button><button class="small" data-a="s" data-i="${esc(p.id)}">Nhại lại</button><button class="small" data-a="d" data-i="${esc(p.id)}">Xóa</button></div></div>`).join('')||'<p class="mut">Trống.</p>';
  $('fxL').innerHTML=all('fix').map(f=>`<div class="ph"><div><s lang="en">${esc(f.wrong)}</s> → <b lang="en">${esc(f.right)}</b><p class="mut">${esc(f.why)}</p></div><button class="small" data-a="d" data-i="${esc(f.id)}">Đã sửa được</button></div>`).join('')||'<p class="mut">Lỗi được sửa khi nói chuyện sẽ tự vào đây.</p>';
  for(const i of ['phL','fxL'])$(i).onclick=e=>{const {a,i:id}=e.target.dataset,r=recs.get(id);if(!r)return;if(a==='d')del(id);else{const t=r.ex||r.en;a==='l'?speak(t):shadow(t)}};
  const ss=all('ses'),dates=new Set(ss.map(s=>s.date));let k=0,d=new Date();if(!dates.has(day(d)))d.setDate(d.getDate()-1);while(dates.has(day(d))){k++;d.setDate(d.getDate()-1)}
  $('nums').innerHTML=[[k,'ngày liên tiếp'],[ss.length,'buổi đã nói'],[ss.reduce((a,s)=>a+s.words,0).toLocaleString('vi-VN'),'từ đã nói'],[ps.length,'cụm từ đã lưu']].map(([a,b])=>`<div><b>${a}</b>${b}</div>`).join('');
  const L=Array.from({length:14},(_,i)=>{const d=new Date();d.setDate(d.getDate()-13+i);return[d.getDate(),ss.filter(s=>s.date===day(d)).reduce((a,s)=>a+s.words,0)]}),mx=Math.max(1,...L.map(x=>x[1]));
  $('days').innerHTML=L.map(([a,w])=>`<div title="${w} từ"><i style="height:${w/mx*85}%"></i>${a}</div>`).join('');
  $('ses').innerHTML=ss.map(s=>{const ok=s.report&&CR.every(([k])=>s.report[k]);return`<details><summary>${esc(s.date.split('-').reverse().join('/'))}: ${esc(s.topic)}${s.mode==='exam'?' (thi thử)':''}${ok?', ước tính '+avg(s.report):''}</summary>${ok?repHTML(s.report,s.words,s.secs):`<p>${esc(s.words)} từ. Buổi này chưa bấm nhận xét.</p>`}</details>`}).join('')||'<p class="mut">Chưa có buổi nào.</p>';
}

/* ---------- Hôm nay ---------- */
const now=new Date(),dn=Math.floor(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate())/DAY),T0=TOPICS[dn%TOPICS.length],S0=SOUNDS[dn%SOUNDS.length];
$('hDay').textContent='Chủ đề '+now.toLocaleDateString('vi-VN',{weekday:'long',day:'numeric',month:'long'});$('hT').textContent=T0.t;$('hVi').textContent=T0.vi;
$('hCue').innerHTML=`<div lang="en"><b>${esc(T0.cue)}</b>You should say:<ul>${T0.b.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></div>`;
$('hPh').innerHTML=T0.ph.map((p,i)=>`<div class="ph"><div><b lang="en">${esc(p[0])}</b><p>${esc(p[1])}</p><p lang="en"><q>${esc(p[2])}</q></p></div><div class="row"><button class="small" data-a="l" data-i="${i}">Nghe</button><button class="small" data-a="s" data-i="${i}">Nhại lại</button><button class="small" data-a="k" data-i="${i}">Lưu</button></div></div>`).join('');
$('hPh').onclick=e=>{const {a,i}=e.target.dataset;if(!a)return;const p=T0.ph[i];if(a==='l')speak(p[0]+'. '+p[2]);if(a==='s')shadow(p[2]);if(a==='k'){keep(...p);e.target.textContent='Đã lưu';e.target.disabled=true}};
$('sT').textContent='Phát âm: '+S0[0].toLowerCase();$('sD').textContent=S0[1];$('sE').textContent=S0[2];const sPlain=S0[2].replace(/[A-Z]{2,}/g,w=>w.toLowerCase());$('sL').onclick=()=>speak(sPlain);$('sS').onclick=()=>shadow(sPlain);
$('hQ').innerHTML=T0.p1.concat(T0.p3).map(x=>`<li>${esc(x)}</li>`).join('');
$('hMod').onclick=async()=>{
  $('modBox').hidden=false;$('modBox').scrollIntoView();$('modT').textContent='Đang viết…';$('hMod').disabled=true;$('modB').textContent='';
  try{const r=await ask(`Write a natural spoken IELTS Part 2 answer at band 9 level, 200-230 words, by a Vietnamese adult living in the Mekong Delta. Card: ${T0.cue}; ${T0.b.join('; ')}. Spoken style: contractions, asides, varied sentences, a clear story. Use 3 of: ${T0.ph.map(p=>p[0]).join('; ')}. Output only the answer in short paragraphs.`,{cache:true,onText:({text})=>{$('modT').textContent=text}});
    $('modT').textContent=r.text;$('modB').innerHTML='<button>Nghe</button><button>Dừng</button>';const b=$('modB').children;b[0].onclick=()=>speak(r.text);b[1].onclick=hush}
  catch(e){$('modT').textContent=sample?errText(e):'Chưa kết nối được Claude. Hãy mở trang này trên claude.ai khi đã đăng nhập.'}
  $('hMod').disabled=false};
$('goTalk').onclick=()=>start(T0);$('goExam').onclick=()=>start(T0,'exam');
$('goExam2').onclick=()=>start(TOPICS[Math.floor(Math.random()*TOPICS.length)],'exam');
$('goFree').onclick=()=>start({t:'Free chat',vi:'Tán gẫu'});
$('goOwn').onclick=()=>{const t=$('own').value.trim();if(t)start({t})};$('own').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)$('goOwn').click()};
$('chips').innerHTML=TOPICS.map((t,i)=>`<button data-i="${i}">${esc(t.t)}<small>${esc(t.vi)}</small></button>`).join('');
$('chips').onclick=e=>{const b=e.target.closest('button');if(b)start(TOPICS[b.dataset.i])};
$('src').innerHTML=SOURCES.map(([h,l])=>`<h2>${esc(h)}</h2><ul>${l.map(([a,u,d])=>`<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(a)}</a><br>${esc(d)}</li>`).join('')}</ul>`).join('');

/* ---------- Điều hướng, khôi phục, kết nối ---------- */
function route(){const v=location.hash.slice(1),ids=[...document.querySelectorAll('[data-v]')],cur=ids.some(s=>s.dataset.v===v)?v:'hom-nay';for(const s of ids)s.hidden=s.dataset.v!==cur;for(const a of $('nav').children)if(a.hash==='#'+cur){a.setAttribute('aria-current','page');$('nav').scrollLeft=a.offsetLeft-60}else a.removeAttribute('aria-current');if(cur!=='noi'&&dict?.active())dict.stop().catch(()=>{});scrollTo(0,0)}
addEventListener('hashchange',route);
let state=null;function snap(){state=chat&&JSON.parse(JSON.stringify(chat))}
const hot=window.claude?.hot;hot?.snapshot?.(()=>({chat:state,txt:$('txt').value}));
const boot=d=>{if(d?.chat&&!chat){chat=d.chat;$('txt').value=d.txt||'';snap();paint()}};
hot?.ready?hot.ready(boot):boot(hot?.data);
let checked=false;
function caps(){$('micWarn').hidden=!checked||!!dict;$('aiWarn').hidden=!checked||!!sample}
route();book();
const use=c=>window.claude?.use?window.claude.use(c).catch(()=>null):Promise.resolve(null);
use('sample').then(s=>{sample=s;if(s)caps()});
use('tts').then(t=>{tts=t});
use('dictation').then(d=>{dict=d;if(d)wireMic();caps()});
setTimeout(()=>{checked=true;caps()},8000);
Promise.all([use('db'),use('user')]).then(async([db,user])=>{
  const id=db&&user&&await user.id();if(!id)return;store={db,path:'data/users/'+id};
  const early=[...recs.values()];
  db.collection(store.path).onSnapshot(s=>{const m=new Map();for(const d of s.docs)m.set(d.id,{...d.data(),id:d.id});recs=m;for(const r of early)if(!m.has(r.id))put(r);early.length=0;book()},()=>{});
}).catch(()=>{});
}
