{
const OFF=!!window.OFFLINE;
const $=i=>document.getElementById(i),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0'),day=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`,words=s=>(s.match(/[\p{L}\p{N}'’-]+/gu)||[]).length;
const DAY=864e5,mmss=s=>`${Math.floor(s/60)}:${pad(s%60)}`;
let N=null,step=0,ready=false,sample,tts,dict,store,recs=new Map(),chat=null,busy=false,ctl=null,timer=null;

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
Topic: ${T.t}.${T.p1?' Possible angles: '+T.p1.concat(T.p3).join(' '):''}${T.facts?' They have just read this news text. Discuss it, but add no facts of your own beyond it, stay balanced on politics, and ask them to retell it first: '+T.facts:''}${T.ph?' Phrases they studied today; use one yourself sometimes and nudge them to use them: '+T.ph.map(p=>p[0]).join('; ')+'.':''}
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
/* Bản lưu trên điện thoại không gọi được Claude: chép lời nhắc rồi mở app Claude */
function handoff(p){$('hoT').value=p;$('hoG').href='https://claude.ai/new?q='+encodeURIComponent(p);$('hoM').textContent='';$('ho').showModal()}
if(OFF){$('hoC').onclick=async()=>{const t=$('hoT');let ok=false;try{await navigator.clipboard.writeText(t.value);ok=true}catch{t.focus();t.select();try{ok=document.execCommand('copy')}catch{}}$('hoM').textContent=ok?'Đã chép. Mở Claude, dán vào rồi gửi.':'Chưa chép được. Chạm giữ ô trên để chép.'};$('hoX').onclick=()=>$('ho').close()}
function start(topic,mode='talk'){
  if(OFF){
    if(mode==='talk'&&!topic.p1)topic={...topic,p1:[],p3:[]};
    chat={mode,topic};const base=rules();chat=null;const end=' When I say "finish", stop and give feedback in Vietnamese: estimated IELTS bands for fluency, vocabulary and grammar, my main mistakes with corrections, and one answer rewritten at band 9. Say clearly that the bands are only estimates. Do not guess about pronunciation if you only see text.';
    return handoff(base+(mode==='exam'?`\n\nRun the test with me one question at a time. Part 1: 5 short questions. Part 2: show this card, give me one minute to prepare, then let me talk for up to two minutes: "${topic.cue}. You should say: ${topic.b.join('; ')}". Part 3: 4 discussion questions. After Part 3, give the feedback without waiting.`:'\n\nWe are talking by voice, so keep each turn short. After each answer, correct at most one real mistake in a few words, then carry on.')+end+' Start now.');
  }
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
const shSink={partial:t=>{$('shR').textContent=t},final:t=>{shHeard+=t},err:t=>{$('shR').textContent=t},state(s){$('shM').textContent=s==='idle'?'Đọc lại':s==='listening'?'Xong':'Chờ…';if(s==='listening')$('shR').textContent='Đang nghe…';if(s==='idle'){if(shHeard.trim())grade();else $('shR').textContent='Chưa nghe được gì. Bấm Đọc lại và nói to hơn một chút.'}}};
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
const disk=()=>{if(OFF)try{localStorage.setItem('ielts-recs',JSON.stringify([...recs.values()]))}catch{}};
function put(r){r={...r,id:r.id||r.k+Date.now()+'-'+n++};recs.set(r.id,r);disk();book();if(store){const {id,...x}=r;const body=JSON.parse(JSON.stringify(x));q=q.then(()=>store.db.doc(store.path+'/'+id).set(body)).catch(()=>saveBad())}}
function del(id){recs.delete(id);disk();book();if(store)q=q.then(()=>store.db.doc(store.path+'/'+id).delete()).catch(()=>saveBad())}
const saveBad=()=>live('Chưa lưu được dữ liệu buổi này.');
function saveSes(){const C=chat;put({k:'ses',id:C.id,at:C.at,date:day(new Date(C.at)),mode:C.mode,topic:C.topic.t,words:C.words,secs:Math.round(C.secs),report:C.report||null})}
function keep(en,vi,ex){en=String(en);if(all('phrase').some(p=>p.en===en))return;put({k:'phrase',en,vi:String(vi||''),ex:String(ex||''),at:Date.now(),box:0,due:Date.now()})}
const GAP=[1,3,7,14,30];let shown=false;
function book(){
  if(ready&&!N)newsList();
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
const modP=`Write a natural spoken IELTS Part 2 answer at band 9 level, 200-230 words, by a Vietnamese adult living in the Mekong Delta. Card: ${T0.cue}; ${T0.b.join('; ')}. Spoken style: contractions, asides, varied sentences, a clear story. Use 3 of: ${T0.ph.map(p=>p[0]).join('; ')}. Output only the answer in short paragraphs.`;
$('hMod').onclick=async()=>{
  if(OFF)return handoff(modP);
  $('modBox').hidden=false;$('modBox').scrollIntoView();$('modT').textContent='Đang viết…';$('hMod').disabled=true;$('modB').textContent='';
  try{const r=await ask(modP,{cache:true,onText:({text})=>{$('modT').textContent=text}});
    $('modT').textContent=r.text;$('modB').innerHTML='<button>Nghe</button><button>Dừng</button>';const b=$('modB').children;b[0].onclick=()=>speak(r.text);b[1].onclick=hush}
  catch(e){$('modT').textContent=sample?errText(e):'Chưa kết nối được Claude. Hãy mở trang này trên claude.ai khi đã đăng nhập.'}
  $('hMod').disabled=false};
$('goTalk').onclick=()=>start(T0);$('goExam').onclick=()=>start(T0,'exam');
$('goExam2').onclick=()=>start(TOPICS[Math.floor(Math.random()*TOPICS.length)],'exam');
$('goFree').onclick=()=>start({t:'Free chat',vi:'Tán gẫu'});
$('goOwn').onclick=()=>{const t=$('own').value.trim();if(t)start({t})};$('own').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)$('goOwn').click()};
$('chips').innerHTML=TOPICS.map((t,i)=>`<button data-i="${i}">${esc(t.t)}<small>${esc(t.vi)}</small></button>`).join('');
$('chips').onclick=e=>{const b=e.target.closest('button');if(b)start(TOPICS[b.dataset.i])};
$('src').innerHTML=SOURCES.concat(MEDIA).map(([h,l])=>`<h2>${esc(h)}</h2><ul>${l.map(([a,u,d])=>`<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(a)}</a><br>${esc(d)}</li>`).join('')}</ul>`).join('');

/* ---------- Tin tức: nghe, chép, đọc, mẫu câu, nói ---------- */
ready=true;const STEPS=['Nghe','Nghe chép','Đọc sâu','Mẫu câu','Nói'],TF={T:'True',F:'False',NG:'Not given'};
const vnd=s=>String(s).split('-').reverse().join('/'),plain=s=>String(s).replace(/[\[\]]/g,''),url=u=>/^https:\/\//.test(u)?u:'';
const lessons=()=>[...all('news').map(r=>({...JSON.parse(r.raw),id:r.id,mine:true})),...NEWS];
const full=()=>N.p.map(x=>plain(x[0])).join('\n\n'),talkTopic=()=>({t:N.t,vi:N.vi,p1:[],p3:N.s,ph:N.v.slice(0,5).map(x=>[...x,'']),facts:full()});
function newsList(){
  const L=lessons();$('nList').innerHTML=L.map((l,i)=>`<div class="ph"><div><span class="mut">${esc(l.tag)}, ${esc(vnd(l.date))}, ${esc(l.lv)}${recs.has('done-'+l.id)?', đúng '+esc(recs.get('done-'+l.id).score):''}</span><br><b lang="en">${esc(l.t)}</b><p>${esc(l.vi)}</p></div><div class="row"><button class="go" data-n="${i}">Học bài này</button>${l.mine?`<button data-x="${i}">Xóa</button>`:''}</div></div>`).join('');
  $('nList').onclick=e=>{const {n,x}=e.target.dataset;if(n)openNews(L[n]);if(x)del(L[x].id)};
}
function openNews(l){N=l;step=0;drawNews();scrollTo(0,0)}
function drawNews(){
  hush();$('nHome').hidden=!!N;$('nOne').hidden=!N;if(!N){newsList();return}
  $('nT').textContent=N.t;$('nVi').textContent=N.vi;
  $('nSrc').innerHTML='Nguồn: '+N.src.filter(s=>url(s[1])).map(s=>`<a href="${esc(url(s[1]))}" target="_blank" rel="noopener">${esc(s[0])}</a>`).join(' · ')+(N.mine?'. Bài do Claude soạn từ tìm kiếm, hãy mở nguồn trước khi trích số liệu.':'');
  $('nSteps').innerHTML=STEPS.map((s,i)=>`<button data-s="${i}" ${i===step?'aria-current="step" class="go"':''}>${i+1}. ${s}</button>`).join('');
  const b=$('nBody'),play=(i='all')=>`<button class="small" data-play="${i}">Nghe</button><button class="small" data-slow="${i}">Nghe chậm</button>`;
  const next=step<4?`<div class="row" style="margin-top:22px"><button class="go" data-next>Sang bước ${step+2}: ${STEPS[step+1].toLowerCase()}</button></div>`:'';
  b.innerHTML=[
()=>`<h2>Nghe hai lần, chưa nhìn chữ</h2><p>Lần đầu nghe lấy ý chính. Lần hai để ý con số và tên riêng, rồi tự trả lời câu hỏi.</p><div class="row" style="margin-bottom:18px">${play()}<button class="small" data-stop>Dừng</button></div><h3>Từ khóa nên biết trước</h3><ul>${N.v.map(x=>`<li><b lang="en">${esc(x[0])}</b>: ${esc(x[1])}</li>`).join('')}</ul><details><summary>${esc(N.g[0])}</summary><p>${esc(N.g[1])}</p></details>`,
()=>`<h2>Nghe từng đoạn, điền chỗ trống</h2><p>Mỗi ô một từ hoặc một số. Nghe lại bao nhiêu lần cũng được.</p>${N.p.map((x,i)=>`<div class="para"><div class="row">${play(i)}</div><p lang="en">${esc(x[0]).replace(/\[([^\]]+)\]/g,(_,w)=>`<input class="gap" type="text" data-w="${w}" aria-label="Từ còn thiếu" autocomplete="off" autocapitalize="off" spellcheck="false" style="width:${Math.max(5,w.length+3)}ch">`)}</p></div>`).join('')}<div class="row"><button class="go" data-check>Kiểm tra</button><button data-show>Hiện đáp án</button><span id="nScore" aria-live="polite"></span></div>`,
()=>`<h2>Đọc từng đoạn, tự hiểu trước rồi mới mở dịch</h2>${N.p.map((x,i)=>`<div class="para"><p lang="en" class="read">${esc(plain(x[0]))}</p><p><b>Cách đọc.</b> ${esc(x[2])}</p><details><summary>Bản dịch</summary><p>${esc(x[1])}</p></details><div class="row">${play(i)}<button class="small" data-shadow="${i}">Nhại lại</button></div></div>`).join('')}<h2 style="margin-top:28px">True, False hay Not given?</h2><p>False là bài nói ngược lại. Not given là bài không nhắc tới, dù nghe có lý.</p>${N.q.map((q,i)=>`<div class="para"><p lang="en"><b>${esc(q[0])}</b></p><div class="row">${Object.keys(TF).map(k=>`<button class="small" data-q="${i}" data-a="${k}">${TF[k]}</button>`).join('')}</div><p aria-live="polite"></p></div>`).join('')}`,
()=>`<h2>Mẫu câu lấy từ bài</h2><p>Đọc ví dụ, rồi viết hoặc nói một câu của riêng mình. Claude sẽ sửa.</p>${N.pat.map((x,i)=>`<div class="para"><p class="read" lang="en"><b>${esc(x[0])}</b></p><p>${esc(x[1])}. <q lang="en">${esc(x[2])}</q> <button class="small" data-say="${i}">Nghe</button></p><p><b>Đến lượt mình.</b> ${esc(x[3])}</p><div class="row"><input type="text" id="pt${i}" lang="en" aria-label="Câu của mình" style="flex:1 1 240px"><button data-mic="${i}" ${dict?'':'hidden'}>Nói</button><button class="go" data-fix="${i}">Sửa giúp</button></div><p id="pr${i}" aria-live="polite" style="white-space:pre-wrap;margin-top:8px"></p></div>`).join('')}<h2 style="margin-top:28px">Từ vựng</h2>${N.v.map((x,i)=>`<div class="ph"><div><b lang="en">${esc(x[0])}</b><p>${esc(x[1])}</p></div><button class="small" data-keep="${i}">Lưu vào sổ từ</button></div>`).join('')}`,
()=>`<h2>Kể lại tin này bằng lời của mình</h2><p>Theo ba ý: chuyện gì xảy ra, vì sao, và mình nghĩ gì. Khoảng một phút, rồi trao đổi tiếp với Maya. Maya đã đọc bài này.</p><ul lang="en">${N.s.map(x=>`<li>${esc(x)}</li>`).join('')}</ul><p>Khung gợi ý: <q lang="en">I read an interesting story about... What happened was... The main reason is... Personally, I think...</q></p><button class="go" data-talk>Nói với Maya về tin này</button>`][step]()+next;
}
$('nSteps').onclick=e=>{const s=e.target.dataset.s;if(s){step=+s;drawNews()}};
$('nBack').onclick=()=>{N=null;drawNews();scrollTo(0,0)};
const same=(a,b)=>{const f=s=>s.toLowerCase().trim().replace(',','.').replace(/[%\s]+$/,'').replace(/\.$/,''),w=['zero','one','two','three','four','five','six','seven','eight','nine','ten'],n=s=>w.includes(s)?String(w.indexOf(s)):s;return n(f(a))===n(f(b))};
$('nBody').onclick=async e=>{
  const b=e.target.closest('button');if(!b)return;const d=b.dataset,txt=i=>i==='all'?full():plain(N.p[i][0]);
  if(d.play)speak(txt(d.play));if(d.slow)speak(txt(d.slow),.75);if('stop' in d)hush();
  if(d.shadow)shadow(txt(d.shadow));if(d.say)speak(N.pat[d.say][2]);
  if('next' in d){step++;drawNews();$('nSteps').scrollIntoView()}
  if('check' in d||'show' in d){const g=[...$('nBody').querySelectorAll('.gap')];let ok=0;for(const x of g){if('show' in d)x.value=x.dataset.w;const y=same(x.value,x.dataset.w);ok+=y;x.classList.toggle('ok',y);x.classList.toggle('no',!y)}
    $('nScore').textContent=`Đúng ${ok}/${g.length}`;if('check' in d)put({k:'done',id:'done-'+N.id,at:Date.now(),score:`${ok}/${g.length}`})}
  if(d.q){const q=N.q[d.q],y=d.a===q[1];b.parentNode.nextElementSibling.textContent=(y?'Đúng. ':`Chưa đúng, đáp án là ${TF[q[1]]}. `)+q[2];for(const x of b.parentNode.children)x.classList.toggle('go',x===b)}
  if(d.keep){const v=N.v[d.keep];keep(v[0],v[1],'');b.textContent='Đã lưu';b.disabled=true}
  if('talk' in d)start(talkTopic());
  if(d.mic){const x=$('pt'+d.mic),o=$('pr'+d.mic);if(dict.active()){dict.stop().catch(()=>{});return}x.value='';micOn({partial:t=>o.textContent=t,final:t=>{x.value=(x.value+t).trimStart()},err:t=>o.textContent=t,state:s=>{b.textContent=s==='idle'?'Nói':'Xong';if(s==='idle')o.textContent=''}})}
  if(d.fix){const x=$('pt'+d.fix).value.trim(),o=$('pr'+d.fix),p=N.pat[d.fix];if(!x){o.textContent='Viết một câu trước nhé.';return}const fp=`A Vietnamese IELTS learner practises the pattern "${p[0]}" (${p[1]}). Task: ${p[3]}\nTheir sentence: ${JSON.stringify(x)}\nReply in Vietnamese, plain text without markdown, at most 4 short lines: whether the pattern is used correctly; the corrected English sentence if there is an error, with the reason; one more natural band 8-9 version in English. Do not invent errors.`;if(OFF)return handoff(fp);b.disabled=true;o.textContent='Đang xem…';
    try{const r=await ask(fp);o.textContent=r.text}catch(e){o.textContent=errText(e)}b.disabled=false}
};
/* Bài mới từ tin trong ngày */
const okL=l=>l&&['t','vi'].every(k=>typeof l[k]==='string'&&l[k])&&[['p',3,2],['v',2,3],['pat',4,2],['q',3,2]].every(([k,n,m])=>Array.isArray(l[k])&&l[k].length>=m&&l[k].every(x=>Array.isArray(x)&&x.length>=n&&x.every(y=>typeof y==='string')))&&l.q.every(x=>TF[x[1]])&&Array.isArray(l.g)&&l.g.length===2&&Array.isArray(l.s)&&l.s.length;
$('nNew').onclick=async()=>{
  const b=$('nNew'),o=$('nMsg'),topic=$('nTopic').value;b.disabled=true;o.textContent='Đang tìm tin và soạn bài, thường mất một đến hai phút…';
  try{
    if(!sample)throw{code:'unavailable'};if(!(await sample.limits()).webSearch)throw{own:'Ở đây chưa tìm được tin trên mạng. Hãy mở trang bằng claude.ai trên trình duyệt.'};
    const td=day(new Date()),had=lessons().map(l=>l.t).join('; ');
    const r=await ask(`Today is ${td}. Search the web for ONE important, well-sourced news story from the last 7 days about: ${topic}. Avoid these stories: ${had}. Prefer official sources and major outlets, and confirm key figures in two sources. If sources disagree or something is only planned, the text must say so. Never fill in a fact you did not find.
Write an ORIGINAL English lesson (do not copy sentences from articles) for a Vietnamese IELTS learner around band ${$('lvl').value} who works in public investment. Neutral tone on politics.
Return ONLY JSON, no citations or markup inside strings:
{"date":"YYYY-MM-DD of the news","t":"English headline","vi":"tiêu đề tiếng Việt","lv":"Band 6.5","src":[["outlet: title","https://..."]],"g":["câu hỏi ý chính bằng tiếng Việt","trả lời"],
"p":[["English paragraph of 45-65 words with exactly 3 single words or numbers wrapped in [square brackets] as listening gaps","bản dịch tiếng Việt","tiếng Việt: giải thích một hoặc hai cấu trúc ngữ pháp, từ nối đáng học trong đoạn"]],
"v":[["phrase","nghĩa tiếng Việt"]],
"pat":[["sentence pattern","cách dùng, tiếng Việt","example","đề bài tự viết câu, tiếng Việt"]],
"q":[["statement in English","T or F or NG","giải thích tiếng Việt"]],
"s":["two IELTS Part 3 questions in English"]}
Exactly 3 paragraphs, 5 vocabulary items, 3 patterns, 3 statements (one each of T, F, NG).`,{webSearch:true});
    const l=asJSON(r.text);if(!okL(l))throw{};
    let src=(Array.isArray(l.src)?l.src:[]).filter(s=>Array.isArray(s)&&url(s[1]));const real=(r.sources||[]).filter(s=>url(s.url)).map(s=>[s.title||s.url,s.url]);
    if(real.length){const set=new Set(real.map(s=>s[1]));src=src.filter(s=>set.has(s[1]));if(!src.length)src=real.slice(0,3)}
    if(!src.length)throw{own:'Chưa tìm được nguồn rõ ràng nên bài này không được lưu. Hãy thử lại hoặc đổi chủ đề.'};
    const lesson={date:/^\d{4}-\d\d-\d\d$/.test(l.date)?l.date:td,tag:$('nTopic').selectedOptions[0].text,lv:String(l.lv||''),t:l.t,vi:l.vi,src:src.slice(0,4).map(s=>[String(s[0]),s[1]]),g:l.g.map(String),p:l.p,v:l.v,pat:l.pat,q:l.q,s:l.s.map(String)};
    put({k:'news',at:Date.now(),raw:JSON.stringify(lesson)});
    o.textContent='';if(!$('nHome').hidden)openNews(lessons()[0]);
  }catch(e){o.textContent=e?.own||errText(e)}
  b.disabled=false;
};

/* ---------- Điều hướng, khôi phục, kết nối ---------- */
function route(){const v=location.hash.slice(1),ids=[...document.querySelectorAll('[data-v]')],cur=ids.some(s=>s.dataset.v===v)?v:'hom-nay';for(const s of ids)s.hidden=s.dataset.v!==cur;for(const a of $('nav').children)if(a.hash==='#'+cur){a.setAttribute('aria-current','page');$('nav').scrollLeft=a.offsetLeft-60}else a.removeAttribute('aria-current');if(cur!=='noi'&&dict?.active())dict.stop().catch(()=>{});scrollTo(0,0)}
addEventListener('hashchange',route);
let state=null;function snap(){state=chat&&JSON.parse(JSON.stringify(chat))}
const hot=window.claude?.hot;hot?.snapshot?.(()=>({chat:state,txt:$('txt').value}));
const boot=d=>{if(d?.chat&&!chat){chat=d.chat;$('txt').value=d.txt||'';snap();paint()}};
hot?.ready?hot.ready(boot):boot(hot?.data);
let checked=false;
function caps(){if(OFF)return;$('micWarn').hidden=!checked||!!dict;$('aiWarn').hidden=!checked||!!sample}
if(OFF){
  try{for(const x of JSON.parse(localStorage.getItem('ielts-recs')||'[]'))recs.set(x.id,x)}catch{}
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(SR){ // micro của trình duyệt, cùng cách gọi với micro của Claude
    let on=false,rec,P=()=>{},F=()=>{},S=()=>{},done=[],up=false,bad=false;
    const run=()=>{rec=new SR();rec.lang='en-US';rec.interimResults=true;rec.onstart=()=>{if(!up){up=true;S({state:'listening'})}};
      rec.onresult=e=>{let t='';for(let i=e.resultIndex;i<e.results.length;i++){const x=e.results[i];if(x.isFinal)F({text:' '+x[0].transcript.trim()});else t+=x[0].transcript}P({text:t})};
      rec.onerror=e=>{if(!['no-speech','aborted'].includes(e.error)){on=false;bad=true}};
      rec.onend=()=>{if(on)return setTimeout(()=>on?run():fin(),150);fin()};rec.start()};
    const fin=()=>{const b=bad;up=bad=false;S({state:'idle',reason:b?'upstream_error':'stopped'});done.splice(0).forEach(f=>f());if(b)sink?.err?.('Trình duyệt chưa cho dùng micro ở file này. Hãy mở bằng Chrome và cho phép micro, hoặc đọc to theo.')};
    dict={active:()=>on||up,start:async()=>{if(on)return;on=true;S({state:'starting'});try{run()}catch{on=false;bad=true;fin()}},stop:()=>new Promise(f=>{if(!on&&!up)return f();done.push(f);on=false;try{rec.stop()}catch{}setTimeout(()=>{if(done.includes(f))fin()},2500)}),onPartial:f=>P=f,onFinal:f=>F=f,onState:f=>S=f};wireMic()}
}
route();book();drawNews();
const use=c=>window.claude?.use?window.claude.use(c).catch(()=>null):Promise.resolve(null);
use('sample').then(s=>{sample=s;if(s)caps()});
use('tts').then(t=>{tts=t});
use('dictation').then(d=>{if(OFF)return;dict=d;if(d)wireMic();caps()});
setTimeout(()=>{checked=true;caps()},8000);
Promise.all([use('db'),use('user')]).then(async([db,user])=>{
  const id=db&&user&&await user.id();if(!id)return;store={db,path:'data/users/'+id};
  const early=[...recs.values()];
  db.collection(store.path).onSnapshot(s=>{const m=new Map();for(const d of s.docs)m.set(d.id,{...d.data(),id:d.id});recs=m;for(const r of early)if(!m.has(r.id))put(r);early.length=0;book()},()=>{});
}).catch(()=>{});
}
